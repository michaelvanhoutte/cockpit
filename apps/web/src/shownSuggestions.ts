import {
  descendantIdsOf,
  itemFromASource,
  panelTakesItems,
  stillOpen,
  workspaceIsDecided,
  type ChildRow,
  type FilingSuggestion,
  type Item,
  type Panel,
} from '@cockpit/shared';

/** The most *File…* shows under Suggested. */
export const SUGGESTIONS_SHOWN = 3;

/**
 * Which of a waiting note's stored suggestions *File…* draws ("Inbox filing
 * suggestions: putting a note inside an Item or merging it is buried in the row
 * menu", issue 2039): those whose target is still there to file on, in the
 * stored order, with no *Guess* once the first of them is *Sure*, and at most
 * three. A target that finished or went since the list was made is dropped
 * before the count, so the next one takes its place.
 */
export function shownSuggestions(
  stored: readonly FilingSuggestion[] | null | undefined,
  stillThere: (suggestion: FilingSuggestion) => boolean,
): FilingSuggestion[] {
  const left = (stored ?? []).filter(stillThere);
  const sureFirst = left[0]?.sureness === 'sure';
  return left.filter((one) => !(sureFirst && one.sureness === 'maybe')).slice(0, SUGGESTIONS_SHOWN);
}

export const SURE_PILL = {
  sure: 'bg-cat-green-tint text-cat-green',
  likely: 'bg-cat-amber-tint text-cat-amber',
  maybe: 'bg-cat-grey-tint text-cat-grey',
} as const;
export const SURE_LABEL = { sure: 'Sure', likely: 'Likely', maybe: 'Guess' } as const;
export const SURE_WORD = { sure: 'sure', likely: 'fairly sure', maybe: 'guessing' } as const;

/** What a suggestion can name, read from the held copy: the one reading *File…*, the chip, the groups and Enter share. */
export interface SuggestionWorld {
  /** The Panels a task can be put on, and not those flagged Never propose: no chip names one, as before. */
  panels: ReadonlyMap<string, Panel>;
  /** The open Items of the Workspace: one waiting in every Inbox belongs to no Workspace to hold anything in. */
  open: ReadonlyMap<string, Item>;
  children: readonly ChildRow[];
}

export interface SuggestionTargets extends SuggestionWorld {
  /** The waiting note the list is on. */
  note: Item;
}

export function suggestionWorld(
  snapshot:
    | { items: readonly Item[]; panels: readonly Panel[]; dashboards: readonly { id: string }[]; children?: readonly ChildRow[] | undefined }
    | undefined,
): SuggestionWorld {
  const dashboards = new Set((snapshot?.dashboards ?? []).map((dashboard) => dashboard.id));
  return {
    panels: new Map((snapshot?.panels ?? []).filter((panel) => panelTakesItems(panel) && !panel.neverPropose && dashboards.has(panel.dashboardId)).map((panel) => [panel.id, panel])),
    open: new Map((snapshot?.items ?? []).filter((one) => stillOpen(one) && workspaceIsDecided(one)).map((one) => [one.id, one])),
    children: snapshot?.children ?? [],
  };
}

export const suggestionTargets = (note: Item, snapshot: Parameters<typeof suggestionWorld>[0]): SuggestionTargets => ({
  ...suggestionWorld(snapshot),
  note,
});

/**
 * Whether the screen can still do what a suggestion says ("Inbox filing suggestions: the row's chip, groups, Enter and
 * File all only know a Panel", issue 2040): a Panel that takes tasks, an Item that is still open and is not the note, and,
 * for a sub-task, is not inside it, or, for extra info, is not from a source on either side, since merging is refused for one.
 */
export function canTakeSuggestion(one: FilingSuggestion, at: SuggestionTargets): boolean {
  if (one.kind === 'panel') return at.panels.has(one.panelId);
  const target = at.open.get(one.itemId);
  if (!target || target.id === at.note.id) return false;
  if (one.kind === 'parent') return !descendantIdsOf(at.children, at.note.id).has(one.itemId);
  return itemFromASource([at.note]) === undefined && itemFromASource([target]) === undefined;
}

/** The target's id, whichever the kind: a Panel's or an Item's. */
export const suggestedTargetId = (one: FilingSuggestion): string => (one.kind === 'panel' ? one.panelId : one.itemId);

/** The first suggestion still possible, which the chip, the row's group, Enter and *File all* take. */
export function topSuggestion(note: Item, at: SuggestionTargets): FilingSuggestion | undefined {
  return shownSuggestions(note.filingSuggestions, (one) => canTakeSuggestion(one, at))[0];
}

/** Rows are grouped under what their top suggestion names: the same kind and the same target. */
export const suggestionGroupKey = (one: FilingSuggestion): string => `${one.kind}:${suggestedTargetId(one)}`;

/**
 * The first Panel the list suggests that can still take the note, whatever kind comes first: what *Move to…* marks
 * *proposed* ("Inbox filing suggestions: the row's chip, groups, Enter and File all only know a Panel", issue 2040).
 */
export function topPanelSuggestion(note: Item, world: SuggestionWorld): string | undefined {
  const one = (note.filingSuggestions ?? []).find((suggestion) => suggestion.kind === 'panel' && world.panels.has(suggestion.panelId));
  return one?.kind === 'panel' ? one.panelId : undefined;
}

/**
 * What an Inbox chip calls a Panel ("Inbox filing suggestions: a chip reading "On Tasks" does not say which of two
 * Tasks Panels", issue 2129): the Panel's name, led by its Dashboard as a group header leads it (`Hiring ▸ Tasks`)
 * where another Panel of the Workspace, on a Dashboard still held, has the same name, compared folded as names are
 * everywhere else. A unique name stays bare.
 */
export function chipPanelName(
  panel: { id: string; name: string; dashboardId: string },
  panels: readonly { id: string; name: string; dashboardId: string }[],
  dashboards: readonly { id: string; name: string }[],
): string {
  const folded = panel.name.trim().toLowerCase();
  const held = new Set(dashboards.map((one) => one.id));
  const shared = panels.some((other) => other.id !== panel.id && held.has(other.dashboardId) && other.name.trim().toLowerCase() === folded);
  const dashboard = dashboards.find((one) => one.id === panel.dashboardId);
  return shared && dashboard ? `${dashboard.name} ▸ ${panel.name}` : panel.name;
}
