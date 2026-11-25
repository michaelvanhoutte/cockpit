import { categoryKey } from './item.js';
import type { Item, Priority } from './item.js';
import type { Panel, PanelSort, SortField } from './panel.js';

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
  return panel.sort;
}

/**
 * One heading of a Panel sorted by Category first, and the rows under it ("Item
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

/** Whether a sort groups its Panel under headings: Category is its first criterion. */
export function groupsByCategory(sort: PanelSort | null): boolean {
  return sort !== null && sort[0]?.field === 'category';
}

/** Whether a sort leaves the order inside each heading to the person, so rows can be dragged among the headings: Category is all of it. */
export function categoryAlone(sort: PanelSort | null): boolean {
  return sort !== null && sort.length === 1 && sort[0]!.field === 'category';
}

/**
 * Rows sorted by Category first, under a heading per category in the order they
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
