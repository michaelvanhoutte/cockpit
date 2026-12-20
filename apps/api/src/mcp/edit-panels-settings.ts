import {
  CONDITIONS_LIMIT,
  CONDITION_VALUES_LIMIT,
  DUE_WINDOWS,
  FILTER_GROUPINGS,
  panelCardSizeSchema,
  panelColumnsSchema,
  panelNewSectionsAtSchema,
  panelGroupingSchema,
  panelViewSchema,
  prioritySchema,
  type DueWindow,
  type FilterGrouping,
  type Priority,
} from '@cockpit/shared';
import { STAGES_AT_MOST, STAGE_NAME_MAX_LENGTH, clashingStageName, stageNameSchema } from '@cockpit/shared/stages';
import { withoutNulls } from './edit-dashboards.js';

/**
 * How `edit_panels` reads the rest of *Panel settings* ("MCP structure tools: a
 * connected app can't set a Panel's stages, view or filter", issue 2316): the
 * view, columns, categories, *Suggest in the Inbox*, where new note sections go
 * and a whiteboard's card size; the stages; and a Filter panel's conditions. Each
 * is read for its shape and limits alone, without the account: what names a Panel
 * or a Dashboard is turned into an id by `planEdit`, which holds what was read.
 * Pure, and proved at L1 (tests/unit/mcp/edit-panels.test.ts).
 */

export const VIEWS = panelViewSchema.options;
/** What `grouped_by` takes: how a Panel of items puts its rows under headings (issue 2444). */
export const GROUPINGS = panelGroupingSchema.options;
/** What `columns` takes: a width, or none for one list. */
export const COLUMN_CHOICES = ['none', ...panelColumnsSchema.options] as const;
export const NEW_SECTION_PLACES = panelNewSectionsAtSchema.options;
export const CARD_SIZES = panelCardSizeSchema.options;
export const STAGE_USES = ['none', 'own', 'same'] as const;
export const GROUP_BYS = FILTER_GROUPINGS;
const STATUSES = ['to_do', 'in_progress'] as const;
const CONDITION_FIELDS = ['dueDate', 'priority', 'panel', 'dashboard', 'status', 'agent', 'waiting'] as const;

/** What each field of a setting change is, beside its Panel. */
export const SETTING_FIELDS = ['view', 'columns', 'grouped_by', 'show_categories', 'suggest_in_inbox', 'new_sections_at', 'card_size'] as const;

/** A condition as given, with the Panels and Dashboards it names still by name or id. */
export type GivenCondition =
  | { field: 'dueDate'; window: DueWindow; orOverdue?: boolean }
  | { field: 'priority'; values: Priority[]; exclude?: boolean }
  | { field: 'panel'; values: string[]; exclude?: boolean }
  | { field: 'dashboard'; values: string[]; exclude?: boolean }
  | { field: 'status'; values: ('to_do' | 'in_progress')[]; exclude?: boolean }
  | { field: 'agent' }
  | { field: 'waiting'; exclude?: boolean };

/** What a setting change carries, each only where it was given. */
export interface GivenSettings {
  view?: (typeof VIEWS)[number];
  /** A width, or null for one list. */
  columns?: 'narrow' | 'medium' | 'wide' | null;
  showCategories?: boolean;
  groupedBy?: (typeof GROUPINGS)[number];
  suggestInInbox?: boolean;
  newSectionsAt?: (typeof NEW_SECTION_PLACES)[number];
  cardSize?: (typeof CARD_SIZES)[number];
}

export interface GivenStages {
  use: (typeof STAGE_USES)[number];
  /** The Panel whose list it shares, with `same`. */
  sameAs?: string;
  /** The names of the steps, in order, with `own`. */
  stages?: string[];
  /** The names of the endings, in order, with `own`; left out, they stay as they are. */
  endings?: string[];
}

export interface GivenFilter {
  sets: GivenCondition[][][];
  /** Left out is nothing, as a save of the Filter without one is. */
  groupBy: FilterGrouping;
}

const isObject = (value: unknown): value is Record<string, unknown> => !!value && typeof value === 'object' && !Array.isArray(value);
const oneOf = <T extends string>(options: readonly T[], value: unknown): value is T => typeof value === 'string' && (options as readonly string[]).includes(value);

export function readSettings(given: Record<string, unknown>, kind: string): GivenSettings | string {
  const settings: GivenSettings = {};
  if (given.view !== undefined) {
    if (!oneOf(VIEWS, given.view)) return `${kind}: view must be one of ${VIEWS.join(', ')}: list, board (a column per step) or due (a column per due date).`;
    settings.view = given.view;
  }
  if (given.columns !== undefined) {
    if (!oneOf(COLUMN_CHOICES, given.columns)) return `${kind}: columns must be one of ${COLUMN_CHOICES.join(', ')}; none is one list.`;
    settings.columns = given.columns === 'none' ? null : given.columns;
  }
  if (given.grouped_by !== undefined) {
    if (!oneOf(GROUPINGS, given.grouped_by)) return `${kind}: grouped_by must be one of ${GROUPINGS.join(', ')}: no headings, a heading per category, or a heading per day the Items were created.`;
    if (given.show_categories !== undefined) return `${kind}: give grouped_by or show_categories, not both: grouping is one choice.`;
    settings.groupedBy = given.grouped_by;
  }
  if (given.show_categories !== undefined) {
    if (typeof given.show_categories !== 'boolean') return `${kind}: show_categories must be true or false.`;
    settings.showCategories = given.show_categories;
  }
  if (given.suggest_in_inbox !== undefined) {
    if (typeof given.suggest_in_inbox !== 'boolean') return `${kind}: suggest_in_inbox must be true or false.`;
    settings.suggestInInbox = given.suggest_in_inbox;
  }
  if (given.new_sections_at !== undefined) {
    if (!oneOf(NEW_SECTION_PLACES, given.new_sections_at)) return `${kind}: new_sections_at must be ${NEW_SECTION_PLACES.join(' or ')}.`;
    settings.newSectionsAt = given.new_sections_at;
  }
  if (given.card_size !== undefined) {
    if (!oneOf(CARD_SIZES, given.card_size)) return `${kind}: card_size must be ${CARD_SIZES.join(' or ')}.`;
    settings.cardSize = given.card_size;
  }
  if (Object.keys(settings).length === 0) return `${kind} needs at least one of ${SETTING_FIELDS.join(', ')}.`;
  return settings;
}

/** A list of names, each a stage's or an ending's: trimmed, one line, and no two the same. */
function readNames(value: unknown, what: 'stage' | 'ending', kind: string, most: number, least: number): string[] | string {
  const field = what === 'stage' ? 'stages' : 'endings';
  if (!Array.isArray(value)) return `${kind}: ${field} must be a list of names.`;
  if (value.length < least) return `${kind}: ${field} holds at least ${least} ${what}${least === 1 ? '' : 's'}.`;
  if (value.length > most) return `${kind}: a list holds at most ${most} ${field}, and this one has ${value.length}.`;
  const names: string[] = [];
  for (const one of value) {
    const name = stageNameSchema.safeParse(one);
    if (!name.success) return `${kind}: a ${what} name is 1 to ${STAGE_NAME_MAX_LENGTH} characters on a single line.`;
    names.push(name.data);
  }
  const clash = clashingStageName(names.map((name) => ({ name })));
  return clash === null ? names : `${kind}: two ${field} are called ${clash}.`;
}

export function readStages(given: Record<string, unknown>, kind: string): GivenStages | string {
  if (!oneOf(STAGE_USES, given.use)) {
    return `${kind}: use must be one of ${STAGE_USES.join(', ')}: none (one In progress column), own (a list of its own, with stages) or same (the list of another Panel, with same_as).`;
  }
  const use = given.use;
  if (use !== 'same' && given.same_as !== undefined) return `${kind}: same_as goes with use same.`;
  if (use !== 'own') {
    for (const field of ['stages', 'endings'] as const) if (given[field] !== undefined) return `${kind}: ${field} goes with use own.`;
  }
  if (use === 'none') return { use };
  if (use === 'same') {
    if (typeof given.same_as !== 'string' || given.same_as.trim() === '') return `${kind}: same_as must be the exact name or id of the Panel whose stages it shares.`;
    return { use, sameAs: given.same_as.trim() };
  }
  const stages = readNames(given.stages, 'stage', kind, STAGES_AT_MOST, 1);
  if (typeof stages === 'string') return stages;
  const read: GivenStages = { use, stages };
  if (given.endings !== undefined) {
    const endings = readNames(given.endings, 'ending', kind, STAGES_AT_MOST, 0);
    if (typeof endings === 'string') return endings;
    read.endings = endings;
  }
  return read;
}

const CONDITION_KEYS: Record<(typeof CONDITION_FIELDS)[number], readonly string[]> = {
  dueDate: ['field', 'window', 'or_overdue'],
  priority: ['field', 'values', 'exclude'],
  panel: ['field', 'values', 'exclude'],
  dashboard: ['field', 'values', 'exclude'],
  status: ['field', 'values', 'exclude'],
  agent: ['field'],
  waiting: ['field', 'exclude'],
};

function readCondition(value: unknown, kind: string): GivenCondition | string {
  if (!isObject(value)) return `${kind}: a condition is an object with a field.`;
  const given = withoutNulls(value);
  const field = given.field;
  if (!oneOf(CONDITION_FIELDS, field)) return `${kind}: a condition's field is one of ${CONDITION_FIELDS.join(', ')}.`;
  const odd = Object.keys(given).filter((name) => !CONDITION_KEYS[field].includes(name));
  if (odd.length) return `${kind}: a condition on ${field} does not take ${odd.join(', ')}; it takes ${CONDITION_KEYS[field].filter((name) => name !== 'field').join(', ') || 'nothing beside field'}.`;
  if (given.exclude !== undefined && typeof given.exclude !== 'boolean') return `${kind}: exclude of a ${field} condition must be true or false.`;
  const exclude = given.exclude === undefined ? {} : { exclude: given.exclude as boolean };
  switch (field) {
    case 'agent':
      return { field };
    case 'waiting':
      return { field, ...exclude };
    case 'dueDate': {
      if (!oneOf(DUE_WINDOWS, given.window)) return `${kind}: a dueDate condition's window is one of ${DUE_WINDOWS.join(', ')}.`;
      if (given.or_overdue !== undefined && typeof given.or_overdue !== 'boolean') return `${kind}: or_overdue must be true or false.`;
      return { field, window: given.window, ...(given.or_overdue === undefined ? {} : { orOverdue: given.or_overdue as boolean }) };
    }
    default: {
      const values = given.values;
      if (!Array.isArray(values)) return `${kind}: a ${field} condition takes a list of values.`;
      if (values.length === 0 && given.exclude !== true) return `${kind}: a ${field} condition names at least one value, unless it is exclude: true, where no value leaves nothing out (an include of no value matches no Item).`;
      if (values.length > CONDITION_VALUES_LIMIT) return `${kind}: a ${field} condition holds at most ${CONDITION_VALUES_LIMIT} values.`;
      if (field === 'priority') {
        const read = values.map((one) => prioritySchema.safeParse(one));
        if (read.some((one) => !one.success)) return `${kind}: a priority is ${prioritySchema.options.join(', ')}.`;
        return { field, values: read.map((one) => one.data!), ...exclude };
      }
      if (field === 'status') {
        if (!values.every((one) => oneOf(STATUSES, one))) return `${kind}: a status is ${STATUSES.join(' or ')}; a Filter only sees open Items.`;
        return { field, values: values as ('to_do' | 'in_progress')[], ...exclude };
      }
      if (!values.every((one) => typeof one === 'string' && one.trim() !== '')) return `${kind}: a ${field} condition's values are exact names or ids of ${field === 'panel' ? 'Panels' : 'Dashboards'}.`;
      return { field, values: (values as string[]).map((one) => one.trim()), ...exclude };
    }
  }
}

export function readFilter(given: Record<string, unknown>, kind: string): GivenFilter | string {
  const sets = given.sets;
  if (!Array.isArray(sets)) return `${kind}: sets must be a list of sets, each a list of rows, each a list of conditions; [] is no conditions.`;
  const read: GivenCondition[][][] = [];
  let total = 0;
  for (const set of sets) {
    if (!Array.isArray(set) || set.length === 0) return `${kind}: a set is a list of at least one row.`;
    const rows: GivenCondition[][] = [];
    for (const row of set) {
      if (!Array.isArray(row) || row.length === 0) return `${kind}: a row is a list of at least one condition.`;
      const conditions: GivenCondition[] = [];
      for (const one of row) {
        const condition = readCondition(one, kind);
        if (typeof condition === 'string') return condition;
        if (conditions.some((other) => other.field === condition.field)) return `${kind}: a field appears once in a row of a Filter; ${condition.field} is twice in one. The same field in two rows is a real question.`;
        conditions.push(condition);
        total += 1;
        if (total > CONDITIONS_LIMIT) return `${kind}: a Filter holds at most ${CONDITIONS_LIMIT} conditions.`;
      }
      rows.push(conditions);
    }
    read.push(rows);
  }
  if (given.group_by !== undefined && !oneOf(GROUP_BYS, given.group_by)) return `${kind}: group_by must be one of ${GROUP_BYS.join(', ')}.`;
  return { sets: read, groupBy: (given.group_by as FilterGrouping | undefined) ?? 'none' };
}
