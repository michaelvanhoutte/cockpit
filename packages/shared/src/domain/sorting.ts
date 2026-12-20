import { categoryKey } from './item.js';
import type { Item, Priority } from './item.js';
import { panelTakesItems, startsWithCategory, withoutCategory } from './panel.js';
import type { Panel, PanelGrouping, PanelSort, SortField } from './panel.js';

/**
 * How a sorted Panel of items orders its rows ("Sort a panel of items by the
 * fields you choose", issue 526): a decision over the Items and the sort, so
 * the browser draws and the Worker answers in the same order.
 */

/**
 * What a Filter nobody has sorted goes by - Due date ascending, then Priority
 * descending, then Created ascending - so choosing nothing changes nothing on
 * screen ("Choose how a Filter's rows are sorted", issue 527).
 */
export const DEFAULT_FILTER_SORT: PanelSort = [
  { field: 'dueDate', direction: 'asc' },
  { field: 'priority', direction: 'desc' },
  { field: 'createdAt', direction: 'asc' },
];

const PRIORITY_RANK: Record<Priority, number> = { low: 0, normal: 1, high: 2 };

/**
 * A to Z, ignoring case - by the locale given, or by the runtime's own where none
 * is: the browser sorts by the person's, and the Worker, whose own differs from
 * one environment to the next, says which (`PANEL_READ_LOCALE`).
 */
const collators = new Map<string | undefined, Intl.Collator>();
function titlesIn(locale: string | undefined): Intl.Collator {
  let held = collators.get(locale);
  if (!held) collators.set(locale, (held = new Intl.Collator(locale, { sensitivity: 'accent' })));
  return held;
}

/**
 * One Item's value for one field, or null where it has none - no title, no
 * priority, no due date.
 */
function valueOf(item: Item, field: SortField): string | number | null {
  if (field === 'title') return item.title.trim() || null;
  if (field === 'category') return item.category?.trim() || null;
  if (field === 'priority') return item.priority ? PRIORITY_RANK[item.priority] : null;
  if (field === 'createdAt') return item.createdAt;
  return item.dueDate ?? null;
}

function compareValues(
  field: SortField,
  one: string | number,
  other: string | number,
  locale: string | undefined,
): number {
  if (field === 'title' || field === 'category') return titlesIn(locale).compare(one as string, other as string);
  if (one === other) return 0;
  return one < other ? -1 : 1;
}

/**
 * A Panel's rows in the order its sort puts them: by the first criterion, then
 * the next wherever two tie, then the order they arrived in - which, handed
 * the order you set, is the last tie-break the issue asks for. `Array.sort` is
 * stable, which is what that last step leans on.
 *
 * **An Item with no value for a criterion goes after every Item that has one,
 * in either direction**, so turning a sort round never brings the undated or
 * untitled rows to the top. Manual (null) is the order handed in.
 */
export function inSortOrder(items: readonly Item[], sort: PanelSort | null, locale?: string): Item[] {
  if (sort === null) return [...items];
  return items.slice().sort((one, other) => {
    for (const { field, direction } of sort) {
      const a = valueOf(one, field);
      const b = valueOf(other, field);
      if (a === null && b === null) continue;
      if (a === null) return 1;
      if (b === null) return -1;
      const compared = compareValues(field, a, b, locale);
      if (compared !== 0) return direction === 'desc' ? -compared : compared;
    }
    return 0;
  });
}

/**
 * How a Panel draws its rows by a sort of its own, or null where it has none -
 * the one reading the board, the mark, the drag and the Worker's Panel read all
 * ask, so they cannot disagree about a Panel.
 *
 * For a Panel of items none is Manual; for a Filter none is the order nobody
 * has changed (`DEFAULT_FILTER_SORT`), which is why the mark stays off it.
 */
export function sortOf(panel: Panel): PanelSort | null {
  // Category is no longer a criterion of a Panel of items (issue 2017): a copy of one this device kept from before
  // still holds one. A Filter draws no headings, so it keeps Category as a criterion.
  return panelTakesItems(panel) ? withoutCategory(panel.sort) : panel.sort;
}

/**
 * Whether a Panel's switch for categories is on ("Item categories: showing them
 * is a Sort criterion you have to edit the sort for…", issue 2017): what the
 * Worker sent, or, for a copy kept from before it did, what its own sort says -
 * Category first means on.
 */
export function showsCategories(panel: Panel): boolean {
  return groupingOf(panel) === 'category';
}

/**
 * How a Panel groups its rows ("Reading digest: a Panel can't show which day its Items came in…", issue 2444): what the
 * Worker sent, or, for a copy kept from before it did, what its switch for categories or its own sort says
 * (`panelGroupingAndSortFrom`). Whether anything is drawn under it also depends on the kind of Panel and its sort:
 * `categoriesDrawn` and `datesDrawn`.
 */
export function groupingOf(panel: Panel): PanelGrouping {
  if (panel.groupedBy !== undefined) return panel.groupedBy;
  return (panel.showCategories ?? startsWithCategory(panel.sort)) ? 'category' : 'none';
}

/**
 * Whether a Panel draws its rows under a heading per day they were created, newest day first: a Panel of items grouped by
 * date, **under any sort and under Manual too**, since days need no order of their own and the rows keep the Panel's order
 * inside a day. Never on a Filter.
 */
export function datesDrawn(panel: Panel): boolean {
  return panelTakesItems(panel) && groupingOf(panel) === 'date';
}

/**
 * Whether a Panel draws its rows under a heading per category: a Panel of items
 * with the switch on and a sort to order each heading by. **Never under
 * Manual**, which has no order to put the headings in (the switch is kept, and
 * draws again once a sort is chosen), and never on a Filter.
 */
export function categoriesDrawn(panel: Panel): boolean {
  return panelTakesItems(panel) && showsCategories(panel) && sortOf(panel) !== null;
}

/**
 * The criteria a Panel's rows are put in order by: its sort, with Category ahead
 * of it where headings are drawn, so each heading's rows are in the Panel's sort
 * and the headings run A to Z with *No category* last whatever way the sort runs.
 */
export function orderOf(panel: Panel): PanelSort | null {
  const sort = sortOf(panel);
  return categoriesDrawn(panel) && sort !== null ? [{ field: 'category', direction: 'asc' }, ...sort] : sort;
}

/**
 * One heading of a Panel drawn under category headings, and the rows under it ("Item
 * categories: a Panel can't be grouped by category", issue 1998): a decision over
 * rows already in order, so the list and every board column draw the same headings.
 */
export interface CategoryGroup {
  /** The category with capitals and surrounding spaces ignored (`categoryKey`), or null for the Items with none. */
  key: string | null;
  /** What the heading says: the spelling of the first Item drawn in it, or null for *No category*. */
  name: string | null;
  /** In the order they arrived, which is the order the sort gave them. */
  items: Item[];
}

/**
 * Rows ordered by Category first (`orderOf`), under a heading per category in the order they
 * come, the Items with no category last under their own. **Two spellings that
 * differ only in capitals or surrounding spaces are one heading**, named as the
 * first Item drawn in it spells it. Null where no row has a category, since a
 * lone *No category* heading groups nothing: the rows are then drawn plain.
 */
export function groupedByCategory(rows: readonly Item[]): CategoryGroup[] | null {
  const groups = new Map<string | null, CategoryGroup>();
  for (const item of rows) {
    const name = item.category?.trim() || null;
    const key = name === null ? null : categoryKey(name);
    const held = groups.get(key);
    if (held) held.items.push(item);
    else groups.set(key, { key, name, items: [item] });
  }
  if (groups.size === 0 || (groups.size === 1 && groups.has(null))) return null;
  return [...groups.values()];
}
