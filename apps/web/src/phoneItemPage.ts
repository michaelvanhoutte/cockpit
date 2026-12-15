import { useSyncExternalStore } from 'react';

/**
 * The Item page a phone has open, as far as the bottom bar needs to know it
 * ("Phone shell: tap opens an Item, long press picks it, the Item page edits in
 * place", issue 2330): that one is open, how many changes it holds unsaved, and
 * how to close it or ask first. **Held in memory and nowhere else**: the page
 * and the bar are far apart in the tree, and the page's own edits are what it
 * publishes, so a reload has nothing to restore.
 */
export interface ItemPage {
  /** Unsaved changes the page counts; 0 once they are saved, put back or given up. */
  changes: number;
  /** Leaves the page, as its Close does. */
  close: () => void;
  /** Asks "Discard N changes?"; `leave` runs if the answer is Discard, with the changes already given up. */
  ask: (leave: () => void) => void;
}

let page: ItemPage | null = null;
const listeners = new Set<() => void>();

const subscribe = (listener: () => void) => {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
};

/** The page says what it holds now, or that it is gone. */
export function publishItemPage(next: ItemPage | null) {
  page = next;
  listeners.forEach((listener) => listener());
}

/** Read where a press is handled, which needs the answer now rather than a render later. */
export function openItemPage(): ItemPage | null {
  return page;
}

/** Whether a phone's Item page is open, for a control that does something else while it is. */
export function useItemPageOpen(): boolean {
  return useSyncExternalStore(
    subscribe,
    () => page !== null,
    () => false,
  );
}
