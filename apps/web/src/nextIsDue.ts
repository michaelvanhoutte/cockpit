import { isLater, itemLabel, type Day, type Item, type Panel } from '@cockpit/shared';
import { weekdayDayYearLabel } from './dateFormat';

/**
 * Saying where the next Item of a repeating Item went ("Recurring items: the next
 * Item can be hidden as later the moment it is made, so it looks lost", issue
 * 2235). A Panel sets aside an Item due more than 30 days out, so a monthly Item
 * finished a few days early has its next one made and not drawn, and reads as
 * lost. The bar says when it is due, with Show.
 *
 * **Decided over two reads of the Workspace**, the one the board already held and
 * the one it holds now, so a finish made on this tab, on another device or by a
 * connected app is the same decision: an Item that repeats, is open and was not
 * in the first read is a next Item. The first read of a board is only the
 * baseline, and said nothing.
 */

/** What the board holds of the Workspace's Items: which it had read before, or null for the first read. */
export type ItemsSeen = ReadonlySet<string>;

export function idsOf(items: readonly Item[]): ItemsSeen {
  return new Set(items.map((item) => item.id));
}

export interface NextIsDue {
  /** The Panel on screen that hides the Item, which Show shows the later Items of. */
  panelId: string;
  /** The Item's own label, as the finish or dismissal that made it names it. */
  label: string;
  /** The line on the bar, whole. */
  what: string;
  /** The same line in the two parts the bar cuts the first of, so a long title never takes the date. */
  split: { title: string; rest: string };
}

export function nextIsDue(c: {
  seen: ItemsSeen | null;
  items: readonly Item[];
  /** The Panels on screen, in the order they are drawn. */
  panels: readonly Panel[];
  today: Day;
  isShown: (panelId: string) => boolean;
  /** What a Panel draws, with or without the Items it sets aside as later. */
  rowsOf: (panel: Panel, hideLater: boolean) => { rows: readonly Item[] };
}): NextIsDue | null {
  if (c.seen === null) return null;
  for (const item of c.items) {
    if (c.seen.has(item.id) || !item.repeatFrequency || item.completedAt !== null || item.deletedAt !== null) continue;
    if (item.dueDate === null || !isLater(item.dueDate, c.today)) continue;
    const hiding = c.panels.find(
      (panel) =>
        !c.isShown(panel.id) &&
        c.rowsOf(panel, false).rows.some((row) => row.id === item.id) &&
        !c.rowsOf(panel, true).rows.some((row) => row.id === item.id),
    );
    if (!hiding) continue;
    const title = `Next “${itemLabel(item)}”`;
    const rest = ` is due ${weekdayDayYearLabel(item.dueDate)}`;
    return { panelId: hiding.id, label: itemLabel(item), what: title + rest, split: { title, rest } };
  }
  return null;
}
