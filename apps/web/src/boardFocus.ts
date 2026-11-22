import { useSyncExternalStore } from 'react';

/**
 * What an opened whiteboard and the column of Panels beside it say to each
 * other ("Brainstorming: give every Dashboard a whiteboard of its own", issue
 * 1829; issue 1917),
 * held outside React so the Panels need none of the board's code: the Items
 * whose cards are selected on the board, which their rows mark, and a card
 * asked to be shown (Relations' *On whiteboards*), which the board selects and
 * brings into view once it is drawn. A row picked in the Panels selects its
 * card the other way, read by the board from the selection itself.
 */
let selected: ReadonlySet<string> = new Set();
let wanted: { panelId: string; cardId: string } | null = null;
const listeners = new Set<() => void>();
const tell = () => listeners.forEach((listener) => listener());
const subscribe = (listener: () => void) => {
  listeners.add(listener);
  return () => listeners.delete(listener);
};

/** The Items whose cards the board has selected now. */
export function selectedOnTheBoard(itemIds: Iterable<string>): void {
  const next = new Set(itemIds);
  if (next.size === selected.size && [...next].every((id) => selected.has(id))) return;
  selected = next;
  tell();
}

/** Whether this Item's card is selected on the board, which its row marks. */
export function useSelectedOnTheBoard(itemId: string): boolean {
  return useSyncExternalStore(subscribe, () => selected.has(itemId), () => false);
}

/** Asks the whiteboard Panel `panelId` to select this card and bring it into view, once it is opened and drawn. */
export function showTheCard(panelId: string, cardId: string): void {
  wanted = { panelId, cardId };
  tell();
}

/** The card asked to be shown on this board, if any, taken so it is shown once. */
export function cardWanted(panelId: string): string | null {
  if (wanted?.panelId !== panelId) return null;
  const { cardId } = wanted;
  wanted = null;
  return cardId;
}

/** Changes whenever a card is asked to be shown, for a board already drawn to hear of it. */
export function useCardWanted(): unknown {
  return useSyncExternalStore(subscribe, () => wanted, () => null);
}

/**
 * Parents made by Combine from a Dashboard ("Brainstorming: cards on the
 * whiteboard can't be nested, combined or moved between boxes", issue 1830),
 * whose card the board draws unfolded to its children once the read brings it.
 */
const toUnfold = new Set<string>();

/** Asks the board to draw this Item's card unfolded when it first has one. */
export function unfoldWhenDrawn(itemId: string): void {
  toUnfold.add(itemId);
}

/** Withdraws the ask, where the change that would have drawn the card was refused. */
export function cancelUnfold(itemId: string): void {
  toUnfold.delete(itemId);
}

/** The Items asked to be unfolded that this board now draws a card of, each taken so it is unfolded once. */
export function takeUnfolds(drawn: ReadonlySet<string>): string[] {
  const now = [...toUnfold].filter((id) => drawn.has(id));
  for (const id of now) toUnfold.delete(id);
  return now;
}
