import type { KeyPress } from '../inboxCollapsed';

/**
 * Whether the assistant's column is open, and the key that opens and closes it
 * ("Assistant: Claude's own app can't see where you are in Cockpit: ask from a
 * chat beside the Dashboard and get an answer about your Items", issue 2406).
 * Remembered in the browser and forgotten at sign-out, as `inboxCollapsed.ts`
 * is. The column itself is fetched when it is first opened.
 */

/** The key that opens and closes the assistant, named in both of its controls' tooltips. */
export const ASSISTANT_KEY = 'a';

const KEY = 'cockpit.assistant-open';

export function readAssistantOpen(store: Storage | undefined): boolean {
  try {
    return store?.getItem(KEY) === '1';
  } catch {
    return false;
  }
}

export function writeAssistantOpen(store: Storage | undefined, open: boolean): void {
  try {
    if (open) store?.setItem(KEY, '1');
    else store?.removeItem(KEY);
  } catch {
    // The column still opens for this visit.
  }
}

/** How wide the column is beside the Dashboard, in pixels: `md:w-96 xl:w-105` in `Column.tsx`. */
export const assistantWidth = (screenWidth: number): number => (screenWidth >= 1280 ? 420 : 384);

/** From this width up, the Dashboard stays beside the chat and a docked Item; below it, the Dashboard gives way until the Item is closed. */
export const DASHBOARD_BESIDE_CHAT_PX = 1440;

/** Whether a key press opens or closes it: never with a modifier held, so Ctrl+A still selects everything. */
export function togglesTheAssistant(press: KeyPress & { shiftKey: boolean }, covered: boolean): boolean {
  if (press.key.toLowerCase() !== ASSISTANT_KEY) return false;
  if (press.ctrlKey || press.altKey || press.metaKey || press.shiftKey) return false;
  return !press.repeat && !press.defaultPrevented && !press.typing && !covered;
}
