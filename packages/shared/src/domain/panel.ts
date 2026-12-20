import { z } from 'zod';
import { swatchSchema } from './swatches.js';
import { NAME_MAX_LENGTH, isSingleLine, prioritySchema, workspaceNameSchema } from './item.js';

/**
 * Panels and the layouts that arrange them ("Panels on a dashboard, with
 * per-screen-size layouts", issue 33).
 *
 * A Panel is a movable, resizable, titled box on a Dashboard
 * (functional-definition.md, "Container hierarchy"). A Layout is that
 * Dashboard's one arrangement of its Panels.
 */

/** The grid every Dashboard is drawn on (architecture.md §4.4, "packages/shared: schema and command rationale", for why twelve). */
export const GRID_COLUMNS = 12;

/**
 * Where a phone ends: 768px, the width where the Inbox stops fitting beside the
 * Dashboard (`ROOM_FOR_THE_INBOX_PX`, `apps/web/src/roomForTheInbox.ts`, which a
 * web test holds equal to this). A window narrower than this is drawn one Panel
 * across, whatever the Dashboard's Layout says, offers no arranging at all, and
 * gets the phone shell ("Phone shell: the bottom bar, the Dashboards sheet and
 * Find", issue 2328). It takes in the Galaxy A55, which is exactly 480px wide.
 */
export const PHONE_WIDTH_BELOW = 768;

/** Whether a window is a phone's: too narrow for a Layout to be drawn or made on it; it is read only for its order. */
export function isPhoneWidth(width: number): boolean {
  return width < PHONE_WIDTH_BELOW;
}

/** The tallest and shortest a row may be set to, in pixels (architecture.md §4.4). */
export const MIN_ROW_HEIGHT = 160;
export const MAX_ROW_HEIGHT = 720;

/** The most Panels the gestures will put across one row (architecture.md §4.4). */
export const MOST_ACROSS = 4;

/** The share a Panel gets when nothing has said otherwise — an equal one (architecture.md §4.4). */
export const DEFAULT_CELL_SPAN = 12;

/** A Panel's title obeys exactly the rules a Workspace's and a Dashboard's name does (`workspaceNameSchema`). */
export const panelNameSchema = workspaceNameSchema;

/**
 * What a Panel is made of: the Items filed into it, the Items a rule gathers
 * onto it ("Add a Filter panel that shows every filed item due in a window",
 * issue 463), or a whiteboard of cards, boxes and lines, drawn as a picture and
 * opened to draw ("Whiteboard Panels: the whiteboard is a pane every Dashboard
 * carries…", issue 1917). Decided when the Panel is made and never after.
 */
export const PANEL_KINDS = ['items', 'filter', 'whiteboard'] as const;
export const panelKindSchema = z.enum(PANEL_KINDS);
export type PanelKind = z.infer<typeof panelKindSchema>;

/**
 * A Panel's kind as it is stored and read back: one of `PANEL_KINDS`, or one a
 * later release made that this one cannot draw ("Whiteboard Panels: Panel kinds
 * are a database rule…", issue 1916). The store holds whatever kind a release
 * wrote, the contract being the only lock on which kinds are made, so a Panel of
 * a kind this release has never heard of is read as it is and drawn as an empty
 * Panel (`panelHoldsRows` answers no) rather than failing the Workspace read.
 *
 * **Compare it only inside the predicates below**, each against a
 * literal checked with `satisfies PanelKind`: any string compiles against this
 * type, so a mistyped kind compared at a call site would never match and never
 * fail to compile.
 *
 * **`text` is never read as a live Panel**: a Panel of text was the third wire
 * kind until "Dashboards: Panels of text go unused" (issue 1932) deleted every
 * one (`0124-text-panels-deleted`), and the store's reads hide any an older
 * release makes after (`panelIsLive`, repo.ts).
 */
export type StoredPanelKind = PanelKind | (string & {});

/**
 * Whether a Panel takes Items filed onto it — a Panel of items alone. Nothing
 * is filed onto a Filter, which gathers what is already filed elsewhere (issue
 * 463).
 */
export function panelTakesItems(panel: { kind: StoredPanelKind }): boolean {
  return panel.kind === ('items' satisfies PanelKind);
}

/**
 * Whether a Panel gathers what is filed elsewhere rather than holding what is
 * filed onto it — a Filter ("Add a Filter panel that shows every filed item due
 * in a window", issue 463). Its own question beside `panelTakesItems`, so
 * adding a kind cannot move what either means out from under its callers.
 */
export function panelGathers(panel: { kind: StoredPanelKind }): boolean {
  return panel.kind === ('filter' satisfies PanelKind);
}

/**
 * Whether a Panel is a whiteboard (issue 1917): it holds no rows, only the
 * cards, boxes and free lines placed on it. Its own question beside the others,
 * so adding a kind cannot move what any means out from under its callers.
 */
export function panelIsAWhiteboard(panel: { kind: StoredPanelKind }): boolean {
  return panel.kind === ('whiteboard' satisfies PanelKind);
}

/**
 * Whether an Item can be filed onto a Panel: a Panel of items, or a whiteboard, where a card is the filing ("Whiteboard Panels:
 * File…, Capture and connected apps can't file onto a whiteboard", issue 2283). Every place that offers Panels to file onto, and
 * every command that files, asks this and not `panelTakesItems`, which is the Panels that hold rows.
 */
export function panelTakesFilings(panel: { kind: StoredPanelKind }): boolean {
  return panelTakesItems(panel) || panelIsAWhiteboard(panel);
}

/**
 * Whether a Panel has rows: a Panel of items or a Filter. Not a whiteboard, nor
 * one of a kind this release cannot draw, which is drawn as an empty Panel with
 * its name, colour and menu.
 */
export function panelHoldsRows(panel: { kind: StoredPanelKind }): boolean {
  return panelTakesItems(panel) || panelGathers(panel);
}

/**
 * The windows a Due date condition can ask for ("Add a Filter panel that shows
 * every filed item due in a window", issue 463).
 *
 * **Named periods rather than a pair of dates.** A Filter is a standing view —
 * *this week* has to mean the week you are in whenever you look at it, which a
 * stored Monday cannot say. Each is resolved against the viewer's own local
 * calendar at the moment the Panel is drawn, which is also why matching takes the
 * viewer's day from its caller (`filters.ts`, in this folder).
 */
export const DUE_WINDOWS = ['overdue', 'today', 'week', 'month', 'quarter', 'none'] as const;
export const dueWindowSchema = z.enum(DUE_WINDOWS);
export type DueWindow = z.infer<typeof dueWindowSchema>;

/**
 * One condition on a Filter, on its Due date.
 *
 * **`field` is written down though `dueConditionSchema` alone would not need
 * it**, so the Priority and Panel conditions below are other members of
 * a union here rather than a reshaping of every stored Filter.
 *
 * `orOverdue` widens the four periods to take in what is already past — ticked
 * by default, because "due today" without it hides exactly the work that most
 * needs looking at. It says nothing on *overdue* or *not set*, which are not
 * periods, and is stored on them all the same so that ticking it, switching
 * window and switching back does not silently lose the answer.
 */
export const dueConditionSchema = z.object({
  field: z.literal('dueDate'),
  window: dueWindowSchema,
  orOverdue: z.boolean().default(true),
});
export type DueCondition = z.infer<typeof dueConditionSchema>;

/**
 * The most values a Priority or Panel condition holds at once ("Filter a
 * Filter panel by priority and type", issue 464).
 *
 * Bounded for the reason `CONDITIONS_LIMIT` (`commands.ts`) bounds the whole
 * list: this is written into the same uncapped column. Three is already every
 * Priority there is; a Panel condition could in principle ask for more, and
 * this is a generous cap rather than a claim about how many anyone would
 * choose.
 */
export const CONDITION_VALUES_LIMIT = 50;

/**
 * One condition on a Filter, on its Priority ("Filter a Filter panel by
 * priority and type", issue 464).
 *
 * **Matches any value it holds, never all of them** — *Priority is High or
 * Normal* is one condition met by either, the same way a Panel condition below
 * reads. An Item with no Priority matches no Priority condition, whatever it
 * asks for: absence is not one of the values on offer.
 */
export const priorityConditionSchema = z.object({
  field: z.literal('priority'),
  values: z.array(prioritySchema).max(CONDITION_VALUES_LIMIT),
  /**
   * Whether the condition leaves its values out rather than asking for them
   * ("Include or exclude a Filter panel condition's values, and filter on To do
   * as well as In progress", issue 908). Absent reads as including, which is
   * what every Filter stored before this meant, so no stored Filter is
   * rewritten.
   */
  exclude: z.boolean().optional(),
});
export type PriorityCondition = z.infer<typeof priorityConditionSchema>;

/**
 * One condition on a Filter, on which Panel an Item is filed on ("Filter a
 * Filter panel by panel, and name the Filters a panel's deletion affects",
 * issue 465). Goals are Panels you file into, so this is what lets a Filter
 * ask "on Q3 goals".
 *
 * **Panel ids, never Panels**, so a stored condition survives a Panel being
 * renamed untouched. A value naming
 * a Panel since deleted is ignored rather than refused, the same choice
 * `panelFilterFrom` makes for a shape it cannot read — and a Panel left
 * with none live matches nothing rather than widening to every Panel, which is
 * the one thing a deleted choice must never silently become.
 *
 * **Only an items Panel is ever offered as a value** (`FilterQuestion.tsx`) —
 * never a Filter, which cannot look at itself or another Filter. Matching does not have to
 * enforce that itself: a Panel's kind is decided when it is made and never
 * after (`panelKindSchema`), so an id once offered stays an items Panel until
 * it is deleted.
 */
export const panelConditionSchema = z.object({
  field: z.literal('panel'),
  values: z.array(z.string().min(1)).max(CONDITION_VALUES_LIMIT),
  /**
   * Whether the condition leaves its values out rather than asking for them
   * ("Include or exclude a Filter panel condition's values, and filter on To do
   * as well as In progress", issue 908). Absent reads as including, which is
   * what every Filter stored before this meant, so no stored Filter is
   * rewritten.
   */
  exclude: z.boolean().optional(),
});
export type PanelCondition = z.infer<typeof panelConditionSchema>;

/**
 * One condition on a Filter, on which Dashboard an Item is filed on ("Include or
 * exclude a Dashboard in a Filter panel's conditions", issue 985): the Panels
 * of a Dashboard as they come and go, where a Panel condition would have to
 * list every one and silently miss a Panel added later.
 *
 * **Dashboard ids, never Dashboards**, for the reason a Panel condition holds
 * Panel ids. A value naming a Dashboard since deleted is ignored, and one left
 * with none live matches nothing under *is* and filters nothing under *is not*,
 * as a Panel condition does.
 *
 * **Not the same question as *Panel is not*.** *Dashboard is not A* hides an
 * Item only when every Panel it is filed on sits on an excluded Dashboard: an
 * Item also filed on a board you still want stays. *Dashboard is A* matches an
 * Item filed on any Panel of A.
 */
export const dashboardConditionSchema = z.object({
  field: z.literal('dashboard'),
  values: z.array(z.string().min(1)).max(CONDITION_VALUES_LIMIT),
  /** As on the other conditions: leave the values out rather than ask for them. */
  exclude: z.boolean().optional(),
});
export type DashboardCondition = z.infer<typeof dashboardConditionSchema>;

/**
 * One condition on a Filter, on whether an Item is To do or In progress
 * ("Mark an item In progress, and see since when", issue 568).
 *
 * **Only the two open statuses are on offer**: a Filter only ever sees an Item
 * still open (`itemsThatAreFiled`, `packages/shared/src/domain/filing.ts`), which is already
 * To do or In progress. Waiting is no status ("Board view: setting an Item
 * waiting takes it out of In progress", issue 1893) and has a condition of its
 * own (`waitingConditionSchema`).
 */
export const statusConditionSchema = z.object({
  field: z.literal('status'),
  /**
   * Which of the open statuses it asks for ("Include or exclude a Filter
   * panel condition's values, and filter on To do as well as In progress",
   * issue 908). Done is not a value: a Filter never draws a Done Item, so
   * asking for it could only ever empty the panel. Absent reads as In progress
   * alone (`statusValuesOf`), which is all a Status condition ever meant
   * before. **A stored `waiting` value is left out when read**
   * (`panelFilterFrom`), nothing rewritten.
   */
  values: z.array(z.enum(['to_do', 'in_progress'])).max(2).optional(),
  /** As on the other conditions: leave the values out rather than ask for them. */
  exclude: z.boolean().optional(),
});
export type StatusCondition = z.infer<typeof statusConditionSchema>;

/** The statuses a Status condition holds - In progress alone where it was stored without any, as every one saved before it took values was. */
export function statusValuesOf(condition: StatusCondition): readonly ('to_do' | 'in_progress')[] {
  return condition.values ?? ['in_progress'];
}

/**
 * One condition on a Filter, on whether an Item is waiting for a reply, which
 * any open Item can be beside its status ("Board view: setting an Item waiting
 * takes it out of In progress", issue 1893): *Waiting is* keeps the waiting
 * Items, *Waiting is not* the others.
 *
 * **Holds only its field and `exclude`**, as an Agent running condition holds
 * only its field. **Accepted risk, as for that condition (issue 985):** the
 * previous release cannot read a Filter holding this kind, so it draws that
 * Filter with nothing chosen, and a save from that state overwrites its
 * conditions.
 */
export const waitingConditionSchema = z.object({
  field: z.literal('waiting'),
  /** As on the other conditions: *is not* where true. */
  exclude: z.boolean().optional(),
});
export type WaitingCondition = z.infer<typeof waitingConditionSchema>;

/**
 * One condition on a Filter, on whether an Item has an agent running on it
 * ("Gather the Items an agent is running on into a Filter panel", issue 1153):
 * an open run in any state, whichever Agent started it, a deleted Agent
 * included - the rule the Dashboard filter's *Agent running* already keeps.
 *
 * **Holds only its field**: no values and no *is not*, so a later *is not* or
 * run-state choice adds an optional field the way the Panel and Status
 * conditions grew one, with no stored Filter rewritten. **Accepted risk, as for
 * the Dashboard condition (issue 985):** the previous release cannot read a
 * Filter holding this kind, so it draws that Filter with nothing chosen, and a
 * save of *Filter…* from that state overwrites all its conditions.
 */
export const agentConditionSchema = z.object({
  field: z.literal('agent'),
});
export type AgentCondition = z.infer<typeof agentConditionSchema>;

/**
 * One condition of a Filter: a Due date, a Priority, a Panel, a
 * Dashboard, a Status or an Agent running condition.
 */
export const filterConditionSchema = z.discriminatedUnion('field', [
  dueConditionSchema,
  priorityConditionSchema,
  panelConditionSchema,
  dashboardConditionSchema,
  statusConditionSchema,
  agentConditionSchema,
  waitingConditionSchema,
]);
export type FilterCondition = z.infer<typeof filterConditionSchema>;

/**
 * One row of a Filter: conditions an Item meets by meeting any one of them
 * ("Join a Filter's rows with and, and a row's alternatives with or", issue
 * 1075). A field appears at most once in a row, and in any number of rows.
 */
export type FilterRow = FilterCondition[];

/**
 * One set of a Filter: rows an Item has to meet every one of. An Item shows when
 * it meets every row of any one set ("Let a Filter hold sets of rows joined by
 * or", issue 1737).
 */
export type FilterSet = FilterRow[];

/**
 * What a Filter's rows are grouped under ("Group a Filter panel's items by the
 * Dashboard or Panel they are filed on", issue 805): nothing, which is the one
 * flat list a Filter always drew, a heading per Dashboard, or a heading per
 * Panel of items.
 *
 * **`none` is what every stored Filter without a setting reads as**, and what a
 * save carrying none writes: a stale tab saving a Filter without one puts it
 * back to the flat list.
 */
export const FILTER_GROUPINGS = ['none', 'dashboard', 'panel'] as const;
export const filterGroupingSchema = z.enum(FILTER_GROUPINGS);
export type FilterGrouping = z.infer<typeof filterGroupingSchema>;

/**
 * What a field read with `.catch` is described as in the API's own document
 * (`/v1/openapi.json`), whose generator has no description of its own for a
 * catch and otherwise refuses to build the document at all.
 */
function described(type: string | string[]) {
  return { type };
}

/**
 * What a Filter shows: its sets, an Item meeting every row of any one of them,
 * each row met by meeting any one of its conditions ("Let a Filter hold sets of
 * rows joined by or", issue 1737) - and what its Items are grouped under
 * (`FilterGrouping`).
 *
 * An object rather than a bare array, so a Filter can grow a setting of its own
 * without every stored one having to be re-read as something else.
 *
 * **A `groupBy` nobody wrote reads as `none`, never as an empty Filter**: the
 * catch is on the field, so a value this release cannot read costs the setting
 * alone and leaves the sets intact. **A Filter stored with `rows` and no `sets`
 * is read as one set** (`panelFilterFrom`); a tab on the previous release reads
 * one stored as `sets` as having no rows.
 */
export const panelFilterSchema = z.object({
  sets: z.array(z.array(z.array(filterConditionSchema))).default([]),
  groupBy: filterGroupingSchema.catch('none').meta(described('string')),
});
export type PanelFilter = z.infer<typeof panelFilterSchema>;

/** A Filter with nothing chosen yet — what a new one is, and what an unreadable one reads as. */
export const NO_CONDITIONS: PanelFilter = { sets: [], groupBy: 'none' };

/**
 * What a stored Filter says, from the text the column holds.
 *
 * **Anything it cannot read is no sets, never a failure.** The column is
 * free-form text written by whichever release stored it, and a Workspace that
 * will not open because one Panel holds a shape this release does not
 * understand is a far worse answer than a Panel saying it has nothing chosen —
 * which is a state the product already draws and already explains.
 *
 * **A Filter stored as `rows` alone is one set of those rows**, so nothing
 * stored before sets is rewritten.
 *
 * **A field repeated within a row is dropped, keeping the first, an empty row
 * is dropped, and a set left empty is dropped.** None can be saved
 * (`setPanelFilterSchema`), but a Filter saved with a field twice before that
 * refusal shipped ("Filter a Filter panel by priority and type", issue 464) is
 * real data; reading it back deduplicated keeps a later, unrelated save of
 * that Panel from being refused for a duplicate the person saving never chose.
 */
export function panelFilterFrom(stored: string | null): PanelFilter | null {
  if (stored === null) return null;
  try {
    const read = panelFilterSchema.safeParse(asSets(withoutType(JSON.parse(stored))));
    if (!read.success) return NO_CONDITIONS;
    return {
      sets: read.data.sets
        .map((set) => set.map(uniqueByField).filter((row) => row.length > 0))
        .filter((set) => set.length > 0),
      groupBy: read.data.groupBy,
    };
  } catch {
    return NO_CONDITIONS;
  }
}

/** A Filter stored with `rows` and no `sets`, as the one set those rows are; anything else as it came. */
function asSets(stored: unknown): unknown {
  if (typeof stored !== 'object' || stored === null) return stored;
  const { rows, sets, ...rest } = stored as { rows?: unknown; sets?: unknown };
  if (sets !== undefined) return { ...rest, sets };
  return Array.isArray(rows) ? { ...rest, sets: [rows] } : rest;
}

/**
 * A stored Filter without its Type conditions, which no release reads any more
 * ("Stop filtering and sorting Panels by Type", issue 1066). Dropped from every
 * row specifically, so a Filter keeps every other condition rather than failing
 * whole, and a row left empty is then dropped with the rest; anything that is
 * not a Filter's shape is passed on for the schema to refuse as before.
 *
 * **A Status condition's stored `waiting` value is left out too** ("Board view:
 * setting an Item waiting takes it out of In progress", issue 1893): Waiting for
 * reply is no status any more, and the condition keeps its other values.
 */
function withoutType(stored: unknown): unknown {
  if (typeof stored !== 'object' || stored === null) return stored;
  const { rows, sets } = stored as { rows?: unknown; sets?: unknown };
  const withoutTypes = (listOfRows: unknown): unknown =>
    Array.isArray(listOfRows)
      ? listOfRows.map((row) =>
          Array.isArray(row)
            ? row
                .filter((one) => !(typeof one === 'object' && one !== null && (one as { field?: unknown }).field === 'type'))
                .map(withoutWaitingValue)
            : row,
        )
      : listOfRows;
  return {
    ...stored,
    ...(Array.isArray(rows) ? { rows: withoutTypes(rows) } : {}),
    ...(Array.isArray(sets) ? { sets: sets.map(withoutTypes) } : {}),
  };
}

/** A Status condition without a `waiting` value; anything else as it came. */
function withoutWaitingValue(condition: unknown): unknown {
  if (typeof condition !== 'object' || condition === null) return condition;
  const { field, values } = condition as { field?: unknown; values?: unknown };
  if (field !== 'status' || !Array.isArray(values)) return condition;
  return { ...condition, values: values.filter((value) => value !== 'waiting') };
}

/** The first condition stored for each field in a row, in order — what `panelFilterFrom` reads a row back as. */
function uniqueByField(row: readonly FilterCondition[]): FilterRow {
  const seen = new Set<FilterCondition['field']>();
  return row.filter((condition) => {
    if (seen.has(condition.field)) return false;
    seen.add(condition.field);
    return true;
  });
}

/** What a Filter's sets are stored as — the one writer, so nothing else has to know the format. */
export function panelFilterAsStored(
  sets: readonly (readonly (readonly FilterCondition[])[])[],
  groupBy: FilterGrouping = 'none',
): string {
  return JSON.stringify({ sets, groupBy });
}

/**
 * What a Panel of items can be sorted by ("Sort a panel of items by the fields
 * you choose", issue 526), in the order Panel settings' Sort tab offers them.
 */
export const SORT_FIELDS = ['title', 'priority', 'createdAt', 'dueDate', 'category'] as const;
export const sortFieldSchema = z.enum(SORT_FIELDS);
export type SortField = z.infer<typeof sortFieldSchema>;

/**
 * What the Sort tab offers: every field but Category, which is no longer a
 * criterion but a switch on the Panel header (`showCategories`; "Item
 * categories: showing them is a Sort criterion you have to edit the sort for…",
 * issue 2017). `SORT_FIELDS` still holds it, so a sort an older release saved is
 * read and `set_panel_sort` from an older tab is accepted.
 */
export const OFFERED_SORT_FIELDS = SORT_FIELDS.filter((field) => field !== 'category');

/**
 * Which way one criterion runs. Ascending is A→Z (Title, Category), Low→High,
 * oldest first, soonest first; an Item with no value goes last
 * either way (`packages/shared/src/domain/sorting.ts`).
 */
export const SORT_DIRECTIONS = ['asc', 'desc'] as const;
export const sortDirectionSchema = z.enum(SORT_DIRECTIONS);
export type SortDirection = z.infer<typeof sortDirectionSchema>;

export const sortCriterionSchema = z.object({
  field: sortFieldSchema,
  direction: sortDirectionSchema,
});
export type SortCriterion = z.infer<typeof sortCriterionSchema>;

/**
 * A Panel's sort: one criterion or more, each field once, the first deciding
 * and each next one breaking the ties the one before it left.
 *
 * **Manual is its absence, never an empty list** — null on the Panel and on
 * `set_panel_sort` alike, so there is one way to say it and switching back
 * leaves the order you set exactly as it was.
 */
export const panelSortSchema = z
  .array(sortCriterionSchema)
  .min(1)
  .max(SORT_FIELDS.length)
  .refine((criteria) => new Set(criteria.map((one) => one.field)).size === criteria.length, {
    message: 'a field appears once in a sort',
  });
export type PanelSort = z.infer<typeof panelSortSchema>;

/**
 * What a stored sort says, from the text the column holds — or null, which is
 * Manual.
 *
 * **Anything it cannot read is Manual, never a failure**, for the reason
 * `panelFilterFrom` gives: a Workspace that will not open over one Panel's
 * setting is far worse than a Panel drawn in the order you set. A field this
 * release has never heard of fails the whole sort rather than being dropped,
 * because the criteria left would be ordering by something nobody chose. A Type
 * criterion, which no release sorts by any more, is the one field dropped
 * ("Stop filtering and sorting Panels by Type", issue 1066): a sort that was
 * only Type is Manual.
 */
export function panelSortFrom(stored: string | null): PanelSort | null {
  if (stored === null) return null;
  try {
    const parsed: unknown = JSON.parse(stored);
    const criteria =
      typeof parsed === 'object' && parsed !== null && Array.isArray((parsed as { criteria?: unknown }).criteria)
        ? (parsed as { criteria: unknown[] }).criteria.filter(
            (one) => !(typeof one === 'object' && one !== null && (one as { field?: unknown }).field === 'type'),
          )
        : parsed;
    const read = z
      .object({ criteria: panelSortSchema })
      .safeParse(Array.isArray(criteria) ? { criteria } : criteria);
    return read.success ? read.data.criteria : null;
  } catch {
    return null;
  }
}

/**
 * A sort without Category, which is no longer a criterion (issue 2017): the
 * criteria left in their order, and Title ascending where Category was all of it,
 * so a sort that ordered something still does. Manual (null) stays Manual, and a
 * sort holding no Category is returned as it came.
 */
export function withoutCategory(sort: PanelSort | null): PanelSort | null {
  if (sort === null || !sort.some((one) => one.field === 'category')) return sort;
  const rest = sort.filter((one) => one.field !== 'category');
  return rest.length > 0 ? rest : [{ field: 'title', direction: 'asc' }];
}

/** Whether a sort starts with Category: what a Panel never switched (`show_categories` null) takes as *categories on*. */
export function startsWithCategory(sort: PanelSort | null): boolean {
  return sort !== null && sort[0]?.field === 'category';
}

/**
 * What a Panel's two stored columns say together: whether it shows categories
 * and what its sort is ("Item categories: showing them is a Sort criterion you
 * have to edit the sort for…", issue 2017). The one reader, so the Worker and a
 * device cannot disagree, and **nothing stored is rewritten**.
 *
 * A switch of 1 is on and 0 is off; **null takes it from the stored sort**:
 * Category first means on. On a Panel of items Category is always dropped from
 * the criteria, and Category alone becomes Title ascending (`withoutCategory`);
 * a Filter, which draws no headings, keeps Category as a criterion and never
 * shows categories. The switch is kept while the Panel is Manual, though nothing
 * is drawn under it.
 */
export function panelCategoriesAndSortFrom(
  storedSort: string | null,
  storedSwitch: number | boolean | null,
  takesItems = true,
): { showCategories: boolean; sort: PanelSort | null } {
  const raw = panelSortFrom(storedSort);
  if (!takesItems) return { showCategories: false, sort: raw };
  const showCategories = storedSwitch === null ? startsWithCategory(raw) : storedSwitch === true || storedSwitch === 1;
  return { showCategories, sort: withoutCategory(raw) };
}

/**
 * What a Panel's three stored columns say together: how it groups its rows, whether it shows categories (what a tab on the
 * older release reads) and its sort. **`grouped_by` wins where it is set; where it is null the switch for categories and the
 * sort say it** (`panelCategoriesAndSortFrom`), so a Panel from before the column keeps its categories, on or off. Only a
 * Panel of items groups; nothing stored is rewritten.
 */
export function panelGroupingAndSortFrom(
  storedSort: string | null,
  storedSwitch: number | boolean | null,
  storedGroupedBy: string | null,
  takesItems = true,
): { groupedBy: PanelGrouping; showCategories: boolean; sort: PanelSort | null } {
  const { showCategories: switched, sort } = panelCategoriesAndSortFrom(storedSort, storedSwitch, takesItems);
  if (!takesItems) return { groupedBy: 'none', showCategories: false, sort };
  const groupedBy = panelGroupingFromStored(storedGroupedBy) ?? (switched ? 'category' : 'none');
  return { groupedBy, showCategories: groupedBy === 'category', sort };
}

/**
 * What a sort is stored as — the one writer, and null for Manual. An object
 * rather than the bare list, so a sort can grow a setting of its own without
 * every stored one being re-read as something else.
 */
export function panelSortAsStored(sort: readonly SortCriterion[] | null): string | null {
  return sort === null ? null : JSON.stringify({ criteria: sort });
}

/**
 * How narrow a column of a Panel's rows may be made, by the name the form gives
 * it ("Split a wide Panel's rows into columns, at a minimum width set in its
 * settings", issue 1207). The name is what is stored, the pixels are what it
 * means: tuning a width is then a release, and no stored Panel changes.
 */
export const PANEL_COLUMN_WIDTHS = { narrow: 360, medium: 480, wide: 620 } as const;
export const panelColumnsSchema = z.enum(['narrow', 'medium', 'wide']);
export type PanelColumns = z.infer<typeof panelColumnsSchema>;
/** The gap between two columns, in pixels. */
export const PANEL_COLUMN_GAP = 24;

/**
 * How a Panel of items or a Filter is drawn: `list`, `board` with a column per
 * stage ("Board view: a Panel can only be a list", issue 1896), or `due`, a
 * board with a column per due date ("Panels: tasks can't be seen or planned by
 * when they are due…", issue 2220). Stored as null for the list, which is what
 * every Panel was.
 */
export const panelViewSchema = z.enum(['list', 'board', 'due']);
export type PanelView = z.infer<typeof panelViewSchema>;

/**
 * How a Panel of items puts its rows under headings ("Reading digest: a Panel can't show which day its Items came in…",
 * issue 2444): one setting with three values, in place of the on and off switch for categories (`showCategories`), which
 * is still written for a tab on the older release. `none` has no headings, `category` one per category, and `date` one per
 * day the Items were created, newest first. Choosing one replaces the other.
 */
export const PANEL_GROUPINGS = ['none', 'category', 'date'] as const;
export const panelGroupingSchema = z.enum(PANEL_GROUPINGS);
export type PanelGrouping = z.infer<typeof panelGroupingSchema>;

/**
 * What a stored `grouped_by` says: a word this release knows, **null for a Panel nobody has grouped since the column
 * came** (which reads its switch for categories, `panelGroupingAndSortFrom`), and `none` for a word it has never heard of.
 */
export function panelGroupingFromStored(stored: string | null): PanelGrouping | null {
  if (stored === null) return null;
  const known = panelGroupingSchema.safeParse(stored);
  return known.success ? known.data : 'none';
}

/**
 * Where *New section* puts the heading in the description of an Item whose
 * first Panel this is ("Description notebook: today's notes need a heading
 * typed by hand", issue 1959): `top` or `bottom`. Stored as `top` or null, null
 * being the bottom every Panel had.
 */
export const panelNewSectionsAtSchema = z.enum(['top', 'bottom']);
export type PanelNewSectionsAt = z.infer<typeof panelNewSectionsAtSchema>;

/**
 * How wide every card on a whiteboard is drawn ("Whiteboard cards: long titles are cut off at a fixed 220 px…", issue 2302):
 * `standard` or `wide`, the widths being `CARD_WIDTHS`. Stored as `wide` or null, null being the Standard every board had.
 */
export const panelCardSizeSchema = z.enum(['standard', 'wide']);
export type PanelCardSize = z.infer<typeof panelCardSizeSchema>;

/** Whether a Panel is drawn as a board: a Panel of items or a Filter that was switched to one, never one of a kind this release cannot draw. */
export function panelIsBoard(panel: { kind: StoredPanelKind; view?: PanelView | null | undefined }): boolean {
  return panel.view === 'board' && panelHoldsRows(panel);
}

/** Whether a Panel is drawn as a board with a column per due date: of the kinds that hold rows, never one this release cannot draw. */
export function panelIsDueBoard(panel: { kind: StoredPanelKind; view?: PanelView | null | undefined }): boolean {
  return panel.view === 'due' && panelHoldsRows(panel);
}

/**
 * A Panel, as it is read back. What a Panel *holds* is not here — a filing is
 * its own shape (`filingSchema` below), because an Item can be filed on
 * several Panels at once ("Panels hold the items filed into them, and the
 * Inbox holds the rest", issue 36; architecture.md §4.4).
 */
export const panelSchema = z.object({
  id: z.string(),
  tenantId: z.string(),
  dashboardId: z.string(),
  name: z.string(),
  /**
   * As stored, whatever it is: a kind a later release made reads as itself, and
   * is drawn as an empty Panel (`panelHoldsRows`). `.catch` covers the field
   * being absent (architecture.md, "packages/shared: schema and command rationale").
   * `text` is the one kind refused, so `.catch` replaces it: the server never
   * sends one ("Dashboards: Panels of text go unused", issue 1932), and a saved
   * read holding one is not drawn offline but replaced by the next answer.
   */
  kind: (z.string().refine((kind) => kind !== 'text') as z.ZodType<StoredPanelKind, string>).catch('items').meta(described('string')),
  /**
   * What every Panel carried while Panels of text existed (issue 1932), and the
   * server no longer sends: accepted and never read, so a Workspace this device
   * saved before then is still drawn offline.
   */
  body: z.string().optional(),
  format: z.string().optional(),
  readOnly: z.boolean().optional(),
  /**
   * Whether a Panel of items is kept out of routing proposals ("Keep a Panel
   * out of proposals with Never propose", issue 848). A copy from before this
   * existed reads as unflagged.
   */
  neverPropose: z.boolean().default(false),
  /**
   * What a Filter gathers, and null on every other Panel. Permissive like
   * `kind`: a copy kept by a browser from before this existed reads as a
   * Panel that is not a Filter rather than as no Panel at all.
   */
  filter: panelFilterSchema.nullable().catch(null).meta(described(['object', 'null'])).default(null),
  /**
   * How a Panel of items draws its rows, and null for Manual — the order the
   * filings carry ("Sort a panel of items by the fields you choose", issue
   * 526). Permissive like `filter`: a copy from before this existed, or one it
   * cannot read, is a Panel in the order you set.
   */
  sort: panelSortSchema.nullable().catch(null).meta(described(['object', 'null'])).default(null),
  /**
   * The narrowest a column of this Panel's rows may be, and null for one list
   * ("Split a wide Panel's rows into columns, at a minimum width set in its
   * settings", issue 1207). Permissive like `sort`: a copy from before this
   * existed, or a width this release has never heard of, reads as one list.
   */
  columns: panelColumnsSchema.nullable().catch(null).meta(described(['string', 'null'])).default(null),
  /**
   * The Panel's colour, drawn on its header and border in the lists, or null
   * for *None* ("Brainstorming: Panels can't be told apart at a glance", issue
   * 1832). Permissive like `columns`: a copy from before this existed, or a
   * name this release has never heard of, reads as *None*; optional so that a
   * Panel built without one is one.
   */
  colour: swatchSchema.nullable().catch(null).meta(described(['string', 'null'])).optional(),
  /**
   * The Workspace's stage list this Panel's board draws between To do and Done,
   * or null for none - one In progress column ("Board view: a Panel has no
   * stages of its own", issue 1894). Panels set *Same as* each other name the
   * same list. Optional and permissive like `colour`: a copy from before this
   * existed has none.
   */
  stageListId: z.string().nullable().catch(null).meta(described(['string', 'null'])).optional(),
  /**
   * Whether the Panel is drawn as a list, a board with a column per stage or a board with a column per due date ("Board
   * view: a Panel can only be a list", issue 1896); null is the list every
   * Panel was. Permissive like `columns`: a copy from before this existed, or
   * a value this release has never heard of, reads as the list.
   */
  view: panelViewSchema.nullable().catch(null).meta(described(['string', 'null'])).optional(),
  /**
   * Whether the Panel draws its rows under a heading per category, which the
   * Worker works out from the stored switch and sort (`panelCategoriesAndSortFrom`,
   * issue 2017). Optional and permissive like `view`: a copy from before this
   * existed has none, and reads it from its own sort (`showsCategories`).
   */
  showCategories: z.boolean().catch(false).meta(described('boolean')).optional(),
  /**
   * How the Panel puts its rows under headings: none, per category or per day (`PANEL_GROUPINGS`), which the Worker works out
   * from the stored column, the switch and the sort (`panelGroupingAndSortFrom`). Optional and permissive like `view`: a copy
   * from before this existed has none and reads it from `showCategories` (`groupingOf`), and a word this release has
   * never heard of is none.
   */
  groupedBy: panelGroupingSchema.catch('none').meta(described('string')).optional(),
  /**
   * Where *New section* goes in the description of an Item on this Panel, `top`,
   * or null for the bottom ("Description notebook: today's notes need a heading
   * typed by hand", issue 1959). Permissive and optional like `view`.
   */
  newSectionsAt: panelNewSectionsAtSchema.nullable().catch(null).meta(described(['string', 'null'])).optional(),
  /**
   * How wide every card on this whiteboard is drawn, `wide`, or null for *Standard* (issue 2302). Permissive and optional like
   * `view`: a copy from before this existed, or a size this release has never heard of, draws Standard.
   */
  cardSize: panelCardSizeSchema.nullable().catch(null).meta(described(['string', 'null'])).optional(),
});
export type Panel = z.infer<typeof panelSchema>;

/** One Panel in one row of a layout, and how much of that row it takes — a share, not a width (architecture.md §4.4). */
export const layoutCellSchema = z.object({
  panelId: z.string(),
  span: z.number(),
});
export type LayoutCell = z.infer<typeof layoutCellSchema>;

/**
 * One row of a layout: the Panels across it, in order, and how tall it is
 * (architecture.md §4.4). **A row carrying a title is a Section** ("Add,
 * rename and delete a titled Section on a Dashboard", issue 896): it holds no
 * Panels and is drawn as a band. A row of Panels carries no title at all, so a
 * copy from before Sections reads exactly as it did.
 */
export const layoutRowSchema = z.object({
  height: z.number().nullable().default(null),
  title: z.string().optional(),
  cells: z.array(layoutCellSchema),
});
export type LayoutRow = z.infer<typeof layoutRowSchema>;

/** Whether a row is a Section: a title and no Panels (`layoutRowSchema`). */
export function rowIsSection<R extends Pick<LayoutRow, 'title'>>(row: R): row is R & { title: string } {
  return typeof row.title === 'string';
}

/** A Section's title obeys the rules a Panel's name does, under its own words, and need not be unique. */
export const sectionTitleSchema = z
  .string()
  .trim()
  .min(1, { message: 'a section needs a title' })
  .max(NAME_MAX_LENGTH, { message: `a section title is at most ${NAME_MAX_LENGTH} characters` })
  .refine(isSingleLine, { message: 'a section title is a single line, without tabs or line breaks' });

/**
 * A Dashboard's one arrangement of its Panels ("Convert every Dashboard to its
 * widest Layout and retire Screen sizes", issue 713; architecture.md,
 * "`packages/shared`: schema and command rationale"). At most one per
 * Dashboard, and none until the Dashboard is first arranged.
 */
export const layoutSchema = z.object({
  id: z.string(),
  tenantId: z.string(),
  dashboardId: z.string(),
  /** The rows, top to bottom, each holding its Panels left to right. */
  rows: z.array(layoutRowSchema).default([]),
});
export type Layout = z.infer<typeof layoutSchema>;

/** A cell on the way *in*, where the limits are real (architecture.md §4.4). */
export const cellInputSchema = z.object({
  panelId: z.string(),
  span: z.number().int().min(1).max(GRID_COLUMNS),
});
export type CellInput = z.infer<typeof cellInputSchema>;

/**
 * A row on the way in: Panels and no title, or a Section's title and nothing
 * else. A row with neither is refused (architecture.md §4.4).
 */
export const rowInputSchema = z
  .object({
    height: z.number().int().min(MIN_ROW_HEIGHT).max(MAX_ROW_HEIGHT).nullable(),
    title: sectionTitleSchema.optional(),
    cells: z.array(cellInputSchema),
  })
  .superRefine((row, ctx) => {
    if (row.title === undefined) {
      if (row.cells.length === 0) {
        ctx.addIssue({ code: 'custom', path: ['cells'], message: 'a row holds at least one panel' });
      }
      return;
    }
    if (row.cells.length > 0) {
      ctx.addIssue({ code: 'custom', path: ['cells'], message: 'a section holds no panels' });
    }
    if (row.height !== null) {
      ctx.addIssue({ code: 'custom', path: ['height'], message: 'a section has no height of its own' });
    }
  });
export type RowInput = z.infer<typeof rowInputSchema>;

/**
 * How a Panel is named wherever it has to be told apart from one of the same
 * name on another Dashboard: "Day to day ▸ Admin & money". The one place the
 * wording lives.
 */
export function panelPlace(dashboardName: string, panelName: string): string {
  return `${dashboardName} ▸ ${panelName}`;
}

/**
 * One Item filed on one Panel, and where it sits in that Panel's order
 * (issue 36; architecture.md §4.4). An Item may be filed on as many Panels as
 * you like; the Inbox is the absence of a filing, not a Panel of its own.
 */
export const filingSchema = z.object({
  panelId: z.string(),
  itemId: z.string(),
  position: z.number(),
});
export type Filing = z.infer<typeof filingSchema>;
