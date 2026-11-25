import { categoryKey, filingsThatFile, itemCategorySchema, type WorkspaceSnapshot } from '@cockpit/shared';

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
  /** What is typed, trimmed, where it names no category in use and would be accepted; null otherwise. */
  offerNew: string | null;
  /** Why what is typed cannot be a category (too long, or not one line), so nothing typed can be picked; null otherwise. */
  refused: string | null;
}

/**
 * The picker's suggestions for an Item ("Item categories: an Item can't be
 * given a category", issue 1997), worked out from the held copy so opening and
 * typing wait on nothing: the categories of the Items filed on the same Panels
 * as this one, itself included, each counted once per Item. A Filter panel
 * files nothing, so a filing left on one counts for neither. Two spellings that
 * differ only in capitals or surrounding spaces are one, named as the first
 * Item drawn spells it. What is typed narrows them, ignoring capitals, and is
 * offered as a new category where it names none of them and the server would
 * take it.
 */
export function categoryChoices(
  snapshot: Pick<WorkspaceSnapshot, 'items' | 'filings' | 'panels'>,
  itemId: string,
  typed: string,
): CategoryChoices {
  const filings = filingsThatFile(snapshot.filings, snapshot.panels);
  const panelIds = new Set(filings.filter((filing) => filing.itemId === itemId).map((filing) => filing.panelId));
  const panels = snapshot.panels.filter((panel) => panelIds.has(panel.id));
  const neighbours = new Set(filings.filter((filing) => panelIds.has(filing.panelId)).map((filing) => filing.itemId));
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
  const parsed = wanted ? itemCategorySchema.safeParse(wanted) : null;
  const refused = parsed && !parsed.success ? (parsed.error.issues[0]?.message ?? null) : null;
  const suggestions = [...used.values()]
    .filter((one) => categoryKey(one.name).includes(categoryKey(wanted)))
    .sort((a, b) => a.name.localeCompare(b.name, undefined, { sensitivity: 'base' }));
  const named = used.has(categoryKey(wanted));
  return {
    panels: panels.map((panel) => panel.name),
    suggestions,
    offerNew: wanted && !named && parsed?.success ? wanted : null,
    refused,
  };
}

/**
 * The line Enter picks before the arrow keys move: with something typed, the
 * category it names exactly, else the new one it offers, never a suggestion it
 * only appears inside; with nothing typed, the category the Item carries, else
 * nothing, since an empty box is not a choice. -1 for none.
 */
export function enterPicks(lines: readonly string[], typed: string, current: string | null): number {
  const wanted = typed.trim();
  const named = wanted === '' ? current : wanted;
  // The new line offered is what is typed, so it is found here too.
  return named === null ? -1 : lines.findIndex((line) => categoryKey(line) === categoryKey(named));
}
