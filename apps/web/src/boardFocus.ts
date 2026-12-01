import { useSyncExternalStore } from 'react';

/**
 * What an opened whiteboard and the column of Panels beside it say to each
 * other ("Brainstorming: give every Dashboard a whiteboard of its own", issue
 * 1829; issue 1917),
 * held outside React so the Panels need none of the board's code: a card asked
 * to be shown (Relations' *On whiteboards*), which the board selects and brings
 * into view once it is drawn. What is selected on the board is the Dashboard's
 * own selection (`selection.ts`), which the rows and the cards both read.
 */
let wanted: { panelId: string; cardId: string } | null = null;
const listeners = new Set<() => void>();
const tell = () => listeners.forEach((listener) => listener());
const subscribe = (listener: () => void) => {
  listeners.add(listener);
  return () => listeners.delete(listener);
};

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
