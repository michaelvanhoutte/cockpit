import { FIRST_DASHBOARD_NAME, FIRST_PANEL_NAME, WORKSPACE_THEMES } from '@cockpit/shared';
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
  const workspace = (change: DashboardChange) => (change.workspace ? ` of ${named(new Map(), 'Workspace', change.workspace)}` : '');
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
  if (settings.groupedBy !== undefined) said.push(settings.groupedBy === 'none' ? 'not grouped' : `grouped by ${settings.groupedBy}`);
  if (settings.showCategories !== undefined) said.push(settings.showCategories ? 'categories shown' : 'categories hidden');
  if (settings.suggestInInbox !== undefined) said.push(`Suggest in the Inbox ${settings.suggestInInbox ? 'on' : 'off'}`);
  if (settings.newSectionsAt !== undefined) said.push(`new note sections at the ${settings.newSectionsAt}`);
  if (settings.cardSize !== undefined) said.push(`cards ${settings.cardSize === 'wide' ? 'wide' : 'standard'}`);
  return said.join(', ');
}

function stagesWords(stages: NonNullable<PanelChange['stagesGiven']>): string {
  if (stages.use === 'none') return 'one In progress column';
  if (stages.use === 'same') return `the steps of ${named(new Map(), 'Panel', stages.sameAs)}`;
  return `the steps ${(stages.stages ?? []).map(quoted).join(', ')}${stages.endings?.length ? ` and the endings ${stages.endings.map(quoted).join(', ')}` : ''}`;
}

/**
 * The words of `edit_panels`'s changes. `cleared` is, by change, what Save would say first of the Items whose stage
 * it clears (`stageLossLine`), said after that change's line, as the app says it before it saves.
 */
export function panelLines(changes: readonly PanelChange[], cleared: readonly (string | null | undefined)[] = []): string[] {
  return panelSteps(changes).map((line, at) => (cleared[at] ? `${line}. ${cleared[at]}` : line));
}

function panelSteps(changes: readonly PanelChange[]): string[] {
  const called = calling(changes.map((change) => [change.as, change.kind === 'add_panel' ? change.name : undefined] as const));
  // A Dashboard a list adds comes by name only: `panel` and `dashboard` here are as the person would write them.
  // Two Panels of one name on two Dashboards are told apart by the Dashboard the change names.
  const panel = (change: PanelChange) => `${named(called, 'Panel', change.panel)}${change.dashboard && !called.has(foldName(change.panel ?? '')) ? ` on ${named(new Map(), 'Dashboard', change.dashboard)}` : ''}`;
  const dashboard = (change: PanelChange) => named(new Map(), 'Dashboard', change.dashboard);
  return changes.map((change) => {
    switch (change.kind) {
      case 'add_panel':
        return `Add the ${change.type === 'filter' ? 'Filter panel' : 'Panel'} ${quoted(change.name!)} to ${dashboard(change)}, ${whereWords(called, change.place)}`;
      case 'rename_panel':
        return `Rename ${panel(change)} to ${quoted(change.name!)}`;
      case 'move_panel_to_dashboard':
        return `Move ${panel(change)} to ${named(new Map(), 'Dashboard', change.toDashboard)}, ${whereWords(called, change.place)}`;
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

/** One list of a card, read: the changes of a tool that sets up Workspaces, Dashboards or Panels, or the lines of any other. */
export type CardList =
  | { tool: 'workspaces'; changes: readonly WorkspaceChange[] }
  | { tool: 'dashboards'; changes: readonly DashboardChange[] }
  /** `lines`, where given, are the list's own words, one to a change, which a change not told as part of a new Dashboard keeps. */
  | { tool: 'panels'; changes: readonly PanelChange[]; lines?: readonly string[] }
  | { tool: 'other'; lines: readonly string[] };

/** A Dashboard the card makes, with its Panels' names as the lists so far leave them. */
interface NewDashboard {
  name: string;
  panels: string[];
  told: boolean;
}

/** A Workspace the card makes, with its Dashboards. */
interface NewWorkspace {
  name: string;
  dashboards: NewDashboard[];
  told: boolean;
}

const same = (one: string, other: string) => foldName(one) === foldName(other);
const andList = (names: readonly string[]) => {
  const all = names.map(quoted);
  return all.length < 2 ? (all[0] ?? '') : `${all.slice(0, -1).join(', ')} and ${all.at(-1)}`;
};
const plural = (count: number, one: string) => (count === 1 ? `the ${one}` : `the ${one}s`);

/**
 * The words of a whole card, a list at a time: **what the person ends up with
 * where the card makes a Workspace or Dashboard**, not the steps that get there. A
 * new Workspace arrives with Dashboard 1 and Panel 1, and a new Dashboard with
 * Panel 1, so a card that renames those and adds others would otherwise say
 * "Rename the Panel “Panel 1”" of things that do not exist yet. Each list keeps
 * its own lines, since each is made or refused on its own: the Dashboards a list
 * gives a new Workspace become one line, "In “Rent”, the Dashboards “Plan” and
 * “Costs”", and the Panels it gives a new Dashboard one line too. Every other
 * change keeps the words of its list.
 */
export function cardLines(lists: readonly CardList[]): string[][] {
  const made: NewWorkspace[] = [];
  const workspaceNamed = (value: string | undefined) => (value === undefined ? undefined : made.find((one) => same(one.name, value)));
  /** A Dashboard the card makes, named as the tools take it: by name, with its Workspace beside it or before a ▸. */
  const dashboardNamed = (value: string | undefined, workspace: string | undefined): NewDashboard | undefined => {
    if (!value) return undefined;
    const parts = value.split('▸').map((part) => part.trim());
    if (parts.length > 2) return undefined;
    const [inWorkspace, name] = parts.length === 2 ? parts : [workspace, parts[0]!];
    const found = made.filter((one) => inWorkspace === undefined || same(one.name, inWorkspace)).flatMap((one) => one.dashboards.filter((dashboard) => same(dashboard.name, name!)));
    return found.length === 1 ? found[0] : undefined;
  };
  // Each line is written once the lists after it are read, as a new Workspace's says only what no later list says.
  const rows: (() => string)[][] = lists.map((list) => {
    switch (list.tool) {
      case 'other':
        return list.lines.map((line) => () => line);
      case 'workspaces': {
        const words = workspaceLines(list.changes);
        return list.changes.map((change, at) => {
          if (change.kind !== 'create_workspace') return () => words[at]!;
          const workspace: NewWorkspace = { name: change.name!, dashboards: [{ name: FIRST_DASHBOARD_NAME, panels: [FIRST_PANEL_NAME], told: false }], told: false };
          made.push(workspace);
          return () => (workspace.told ? `Make the Workspace ${quoted(workspace.name)}` : words[at]!);
        });
      }
      case 'dashboards': {
        const words = dashboardLines(list.changes);
        const aliases = new Map<string, NewDashboard>();
        const lines: (() => string)[] = [];
        const summed = new Map<NewWorkspace, { names: string[]; dashboards: NewDashboard[] }>();
        for (const [at, change] of list.changes.entries()) {
          let into: NewWorkspace | undefined;
          if (change.kind === 'add_dashboard') {
            into = workspaceNamed(change.workspace);
            if (into) {
              const dashboard: NewDashboard = { name: change.name!, panels: [FIRST_PANEL_NAME], told: false };
              into.dashboards.push(dashboard);
              if (change.as) aliases.set(foldName(change.as), dashboard);
            }
          } else if (change.kind === 'rename_dashboard') {
            const dashboard = aliases.get(foldName(change.dashboard ?? '')) ?? dashboardNamed(change.dashboard, change.workspace);
            into = dashboard && made.find((one) => one.dashboards.includes(dashboard));
            if (dashboard) dashboard.name = change.name!;
          }
          if (!into) {
            lines.push(() => words[at]!);
            continue;
          }
          into.told = true;
          if (!summed.has(into)) {
            const sum = { names: [] as string[], dashboards: [] as NewDashboard[] };
            summed.set(into, sum);
            const workspace = into;
            lines.push(() => {
              // A Dashboard no later list gives Panels keeps the one it arrives with, which is said.
              const bare = sum.dashboards.flatMap((dashboard, at) => (dashboard.told ? [] : [sum.names[at]!]));
              const tail = bare.length === 0 ? '' : bare.length === sum.names.length ? (bare.length === 1 ? ', with a Panel' : ', each with a Panel') : bare.length === 1 ? `, with a Panel on ${andList(bare)}` : `, with a Panel on each of ${andList(bare)}`;
              return `In ${quoted(workspace.name)}, ${plural(sum.names.length, 'Dashboard')} ${andList(sum.names)}${tail}`;
            });
          }
        }
        // The names as this list leaves them: a later list that renames one again says so itself.
        for (const [workspace, sum] of summed) {
          sum.dashboards.push(...workspace.dashboards);
          sum.names.push(...workspace.dashboards.map((dashboard) => dashboard.name));
        }
        return lines;
      }
      case 'panels': {
        const words = list.lines?.length === list.changes.length ? list.lines : panelLines(list.changes);
        const lines: (() => string)[] = [];
        const summed = new Map<NewDashboard, { called: string; names: string[] }>();
        for (const [at, change] of list.changes.entries()) {
          let into: NewDashboard | undefined;
          // A Filter panel, or one given a place, keeps its own line, which says so.
          if (change.kind === 'add_panel' && !change.place && change.type !== 'filter') {
            into = dashboardNamed(change.dashboard, change.workspace);
            into?.panels.push(change.name!);
          } else if (change.kind === 'rename_panel') {
            // Looked for where the tool looks: on the Dashboard given, else in the Workspace given, else anywhere.
            const candidates = change.dashboard
              ? [dashboardNamed(change.dashboard, change.workspace)].filter((one) => one !== undefined)
              : made
                  .filter((workspace) => change.workspace === undefined || same(workspace.name, change.workspace))
                  .flatMap((workspace) => workspace.dashboards)
                  .filter((dashboard) => dashboard.panels.some((name) => same(name, change.panel ?? '')));
            const found = candidates.length === 1 ? candidates[0]! : undefined;
            const at = found ? found.panels.findIndex((name) => same(name, change.panel ?? '')) : -1;
            if (found && at >= 0 && found.panels.filter((name) => same(name, change.panel ?? '')).length === 1) {
              found.panels[at] = change.name!;
              into = found;
            }
          }
          if (!into) {
            lines.push(() => words[at]!);
            continue;
          }
          into.told = true;
          if (!summed.has(into)) {
            const sum = { called: '', names: [] as string[] };
            summed.set(into, sum);
            lines.push(() => `On ${quoted(sum.called)}, ${plural(sum.names.length, 'Panel')} ${andList(sum.names)}`);
          }
        }
        // The Dashboard's name and Panels as this list leaves them: a later list that renames it says so itself.
        for (const [dashboard, sum] of summed) {
          sum.called = dashboard.name;
          sum.names.push(...dashboard.panels);
        }
        return lines;
      }
    }
  });
  return rows.map((row) => row.map((line) => line()));
}

/** The words of `create_whiteboard`'s call. */
export function newWhiteboardLine(name: string, dashboard: string): string {
  return `Add the whiteboard ${quoted(name)} to ${named(new Map(), 'Dashboard', dashboard)}`;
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
