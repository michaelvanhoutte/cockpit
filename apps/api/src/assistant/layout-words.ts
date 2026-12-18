import { WORKSPACE_THEMES } from '@cockpit/shared';
import { foldName } from '../domain/names.js';
import type { Change as DashboardChange } from '../mcp/edit-dashboards.js';
import type { Change as PanelChange } from '../mcp/edit-panels.js';
import type { Change as WhiteboardChange } from '../mcp/edit-whiteboard.js';
import type { Change as WorkspaceChange } from '../mcp/edit-workspaces.js';

/**
 * What a list of changes to the layout will do, in plain words ("Assistant:
 * setting up a Workspace takes a form per Dashboard and Panel", issue 2412):
 * **written here, from the changes as the structure tools read them**, never by
 * Claude, so the card says what Yes makes and not what Claude says it makes. Each
 * change is one line, in the words the app uses for the thing. A Workspace, Panel
 * or box a list names by the `as` it gave an earlier change is said by the name
 * that change gave it, and an id is said as "a Panel" and the like, never shown.
 *
 * Pure, and proved at L0 (tests/unit/assistant/layout-words.test.ts).
 */

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const quoted = (name: string) => `“${name}”`;

/** What a list calls things by: the name each `as` stands for. */
type Called = Map<string, string>;

function calling(entries: readonly (readonly [string | undefined, string | undefined])[]): Called {
  return new Map(entries.flatMap(([as, name]) => (as && name ? [[foldName(as), name] as const] : [])));
}

/** A thing the list names: by the name it was given if it was made by the list, else as written; an id is not shown. */
const named = (called: Called, what: string, value: string | undefined): string => {
  if (!value) return `the ${what}`;
  if (UUID.test(value)) return `a ${what}`;
  return `the ${what} ${quoted(called.get(foldName(value)) ?? value)}`;
};

const colourName = (name: string): string => WORKSPACE_THEMES.find((theme) => foldName(theme.name) === foldName(name))?.name ?? name;

/** The words of `edit_workspaces`'s changes. */
export function workspaceLines(changes: readonly WorkspaceChange[]): string[] {
  const called = calling(changes.map((change) => [change.as, change.kind === 'create_workspace' ? change.name : undefined]));
  const workspace = (change: WorkspaceChange) => named(called, 'Workspace', change.workspace);
  return changes.map((change) => {
    switch (change.kind) {
      case 'create_workspace':
        return `Make the Workspace ${quoted(change.name!)}, with a Dashboard and a Panel`;
      case 'rename_workspace':
        return `Rename ${workspace(change)} to ${quoted(change.name!)}`;
      case 'set_workspace_colour':
        return `Give ${workspace(change)} the colour ${colourName(change.colour!)}`;
      case 'move_workspace':
        return `Move ${workspace(change)} to place ${change.to} in the tabs`;
    }
  });
}

type Place = NonNullable<DashboardChange['place']> | NonNullable<PanelChange['place']>;

/** Where something is put, as the app's own words for a place on a Dashboard. */
function whereWords(called: Called, place: Place | undefined): string {
  if (!place) return 'at the end';
  const row = 'row' in place && place.row === 'same' ? ' in its row' : '';
  if (place.panel) return `${place.side} ${named(called, 'Panel', place.panel)}${row}`;
  return `${place.side} the Section ${quoted(place.section!)}${place.nth ? ` (number ${place.nth} from the top)` : ''}`;
}

/** The words of `edit_dashboards`'s changes. */
export function dashboardLines(changes: readonly DashboardChange[]): string[] {
  const called = calling([
    ...changes.map((change) => [change.as, change.kind === 'add_dashboard' ? change.name : undefined] as const),
  ]);
  const dashboard = (change: DashboardChange) => named(called, 'Dashboard', change.dashboard);
  const workspace = (change: DashboardChange) => (change.workspace ? ` of the Workspace ${quoted(change.workspace)}` : '');
  return changes.map((change) => {
    switch (change.kind) {
      case 'add_dashboard':
        return `Add the Dashboard ${quoted(change.name!)} to ${named(called, 'Workspace', change.workspace)}`;
      case 'rename_dashboard':
        return `Rename ${dashboard(change)}${workspace(change)} to ${quoted(change.name!)}`;
      case 'move_dashboard':
        return `Move ${dashboard(change)}${workspace(change)} to place ${change.to} in the tabs`;
      case 'add_section':
        return `Add the Section ${quoted(change.title!)} to ${dashboard(change)}, ${whereWords(called, change.place)}`;
      case 'rename_section':
        return `Rename the Section ${quoted(change.section!)} on ${dashboard(change)} to ${quoted(change.title!)}`;
      case 'move_section':
        return `Move the Section ${quoted(change.section!)} on ${dashboard(change)} ${whereWords(called, change.place)}`;
      case 'restore_dashboard':
        return 'Put back a Dashboard that was deleted';
      default:
        // A delete is refused before the words are written; an unknown kind is said as it is.
        return String(change.kind);
    }
  });
}

const SORT_FIELDS: Record<string, string> = { title: 'Title', priority: 'Priority', createdAt: 'Created', dueDate: 'Due date', category: 'Category' };
const VIEWS: Record<string, string> = { list: 'a list', board: 'a board by step', due: 'a board by due date' };

function settingsWords(settings: NonNullable<PanelChange['settings']>): string {
  const said: string[] = [];
  if (settings.view !== undefined) said.push(`shown as ${VIEWS[settings.view] ?? settings.view}`);
  if (settings.columns !== undefined) said.push(settings.columns === null ? 'one list' : `${settings.columns} columns`);
  if (settings.showCategories !== undefined) said.push(settings.showCategories ? 'categories shown' : 'categories hidden');
  if (settings.suggestInInbox !== undefined) said.push(`Suggest in the Inbox ${settings.suggestInInbox ? 'on' : 'off'}`);
  if (settings.newSectionsAt !== undefined) said.push(`new note sections at the ${settings.newSectionsAt}`);
  if (settings.cardSize !== undefined) said.push(`cards ${settings.cardSize === 'wide' ? 'wide' : 'standard'}`);
  return said.join(', ');
}

function stagesWords(stages: NonNullable<PanelChange['stagesGiven']>): string {
  if (stages.use === 'none') return 'one In progress column';
  if (stages.use === 'same') return `the steps of ${quoted(stages.sameAs ?? '')}`;
  return `the steps ${(stages.stages ?? []).map(quoted).join(', ')}${stages.endings?.length ? ` and the endings ${stages.endings.map(quoted).join(', ')}` : ''}`;
}

/** The words of `edit_panels`'s changes. */
export function panelLines(changes: readonly PanelChange[]): string[] {
  const called = calling(changes.map((change) => [change.as, change.kind === 'add_panel' ? change.name : undefined] as const));
  // A Dashboard a list adds comes by name only: `panel` and `dashboard` here are as the person would write them.
  const panel = (change: PanelChange) => named(called, 'Panel', change.panel);
  const dashboard = (change: PanelChange) => named(new Map(), 'Dashboard', change.dashboard);
  return changes.map((change) => {
    switch (change.kind) {
      case 'add_panel':
        return `Add the ${change.type === 'filter' ? 'Filter panel' : 'Panel'} ${quoted(change.name!)} to ${dashboard(change)}, ${whereWords(called, change.place)}`;
      case 'rename_panel':
        return `Rename ${panel(change)} to ${quoted(change.name!)}`;
      case 'move_panel_to_dashboard':
        return `Move ${panel(change)} to the Dashboard ${quoted(change.toDashboard!)}, ${whereWords(called, change.place)}`;
      case 'place_panel':
        return `Move ${panel(change)} ${whereWords(called, change.place)}`;
      case 'set_panel_colour':
        return `Colour ${panel(change)} ${change.colour ?? 'none'}`;
      case 'set_panel_sort':
        return `Sort ${panel(change)} by ${change.sort ? change.sort.map((one) => `${SORT_FIELDS[one.field] ?? one.field} ${one.direction === 'desc' ? 'descending' : 'ascending'}`).join(', then ') : 'hand, in the order you put it'}`;
      case 'set_panel_settings':
        return `Set ${panel(change)}: ${settingsWords(change.settings ?? {})}`;
      case 'set_panel_stages':
        return `Give ${panel(change)} ${stagesWords(change.stagesGiven!)}`;
      case 'set_panel_filter':
        return `Set the conditions of ${panel(change)}${change.filter && change.filter.groupBy !== 'none' ? `, grouped by ${change.filter.groupBy}` : ''}`;
      case 'restore_panel':
        return 'Put back a Panel that was deleted';
      default:
        return String(change.kind);
    }
  });
}

/** The words of `create_whiteboard`'s call. */
export function newWhiteboardLine(name: string, dashboard: string): string {
  return `Add the whiteboard ${quoted(name)} to the Dashboard ${quoted(dashboard)}`;
}

/** The words of `edit_whiteboard`'s changes. `titles` names an Item by its id, where Cockpit knows it. */
export function whiteboardLines(changes: readonly WhiteboardChange[], titles: ReadonlyMap<string, string> = new Map()): string[] {
  const called = calling(changes.map((change) => [change.as, change.kind === 'draw_box' ? change.label : undefined] as const));
  const item = (value: string | undefined) => {
    const id = value?.match(/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/i)?.[0];
    const title = id ? titles.get(id.toLowerCase()) : undefined;
    return title ? quoted(title) : 'an Item';
  };
  const box = (value: string | undefined) => named(called, 'box', value);
  const card = (value: string | undefined) => named(called, 'card', value);
  const inBox = (change: WhiteboardChange) => (change.in ? ` in ${box(change.in)}` : '');
  const size = (change: WhiteboardChange) => [change.w !== undefined ? `${Math.round(change.w)} wide` : '', change.h !== undefined ? `${Math.round(change.h)} high` : ''].filter(Boolean).join(', ');
  return changes.map((change) => {
    switch (change.kind) {
      case 'rename_whiteboard':
        return `Rename the whiteboard to ${quoted(change.name!)}`;
      case 'place_card':
        return `Put ${item(change.item)} on the whiteboard as a card${inBox(change)}`;
      case 'move_card':
        return `Move ${card(change.card)}${inBox(change)}`;
      case 'take_card_off':
        return `Take ${card(change.card)} off the whiteboard`;
      case 'draw_box':
        return `Draw the box ${quoted(change.label ?? '')}${change.colour ? `, ${change.colour}` : ''}${inBox(change)}`;
      case 'rename_box':
        return `Rename ${box(change.box)} to ${quoted(change.label ?? '')}`;
      case 'set_box_colour':
        return `Colour ${box(change.box)} ${change.colour ?? 'none'}`;
      case 'resize_box':
        return `Resize ${box(change.box)}${size(change) ? ` to ${size(change)}` : ''}`;
      case 'collapse_box':
        return `Collapse ${box(change.box)}`;
      case 'expand_box':
        return `Expand ${box(change.box)}`;
      case 'move_box':
        return `Move ${box(change.box)}${inBox(change)}`;
      case 'link_items':
        return `Link ${item(change.from)} to ${item(change.to)}${change.label ? ` as ${quoted(change.label)}` : ''}`;
      case 'set_link_kind':
        return `Change the kind of a link to ${quoted(change.line_kind ?? '')}`;
      case 'set_link_label':
        return change.label ? `Label a link ${quoted(change.label)}` : 'Take the label off a link';
      case 'unlink_items':
        return 'Take a link off the whiteboard';
      case 'draw_line':
        return `Draw a line${change.label ? ` labelled ${quoted(change.label)}` : ''}`;
      case 'set_line_label':
        return change.label ? `Label a line ${quoted(change.label)}` : 'Take the label off a line';
      case 'delete_line':
        return 'Take a line off the whiteboard';
      default:
        // A box delete is refused before the words are written.
        return String(change.kind);
    }
  });
}
