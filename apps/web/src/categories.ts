import { CATEGORY_LENGTH, categoryKey, type WorkspaceSnapshot } from '@cockpit/shared';

/** One category in use, with how many Items carry it. */
export interface CategorySuggestion {
  name: string;
  count: number;
}

/** What the category picker offers for what is typed. */
export interface CategoryChoices {
  /** The names of the Panels the Item is filed on, which its suggestions come from. */
  panels: string[];
  /** The categories used on those Panels that match what is typed, A to Z, each with how many Items carry it. */
  suggestions: CategorySuggestion[];
  /** What is typed, trimmed, where it names no category in use and fits the limit; null otherwise. */
  offerNew: string | null;
  /** That what is typed is longer than a category may be, so nothing typed can be picked. */
  tooLong: boolean;
}

/**
 * The picker's suggestions for an Item ("Item categories: an Item can't be
 * given a category", issue 1997), worked out from the held copy so opening and
 * typing wait on nothing: the categories of the Items filed on the same Panels
 * as this one, itself included, each counted once per Item. Two spellings that
 * differ only in capitals or surrounding spaces are one, named as the first
 * Item drawn spells it. What is typed narrows them, ignoring capitals, and is
 * offered as a new category where it names none of them.
 */
export function categoryChoices(
  snapshot: Pick<WorkspaceSnapshot, 'items' | 'filings' | 'panels'>,
  itemId: string,
  typed: string,
): CategoryChoices {
  const panelIds = new Set(snapshot.filings.filter((filing) => filing.itemId === itemId).map((filing) => filing.panelId));
  const panels = snapshot.panels.filter((panel) => panelIds.has(panel.id));
  const live = new Set(panels.map((panel) => panel.id));
  const neighbours = new Set(snapshot.filings.filter((filing) => live.has(filing.panelId)).map((filing) => filing.itemId));
  const used = new Map<string, CategorySuggestion>();
  for (const item of snapshot.items) {
    const name = item.category?.trim();
    if (!name || !neighbours.has(item.id)) continue;
    const key = categoryKey(name);
    const held = used.get(key);
    if (held) held.count += 1;
    else used.set(key, { name, count: 1 });
  }
  const wanted = typed.trim();
  const tooLong = wanted.length > CATEGORY_LENGTH;
  const suggestions = [...used.values()]
    .filter((one) => categoryKey(one.name).includes(categoryKey(wanted)))
    .sort((a, b) => a.name.localeCompare(b.name, undefined, { sensitivity: 'base' }));
  const named = used.has(categoryKey(wanted));
  return {
    panels: panels.map((panel) => panel.name),
    suggestions,
    offerNew: wanted && !named && !tooLong ? wanted : null,
    tooLong,
  };
}
