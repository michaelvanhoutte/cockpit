import type { ReadableWorkspace } from '@cockpit/shared';
import type { StageList } from '@cockpit/shared/stages';
import { foldName } from './names.js';

/**
 * What a connected app reads of how Cockpit is arranged ("MCP structure tools: a
 * connected app can't see how Cockpit is arranged", issue 2312): the names of the
 * Workspaces and their Dashboards, or one Workspace's or Dashboard's rows.
 *
 * **Names first, then one place.** With no scope the answer carries names, ids
 * and colours alone, so an account with a great many Panels costs the same read
 * as one with none; a scope names one place and reads that place only. The scope
 * is matched exactly (case folded, as Panel names are), so the app, which matches
 * what the user said loosely against the names itself, never hands the whole
 * account over by naming a prefix.
 */

/** A Workspace with its Dashboards, names and ids only. */
export interface StructureNames {
  id: string;
  name: string;
  /** The Workspace's tint, which the palette names. */
  colour: string;
  dashboards: { id: string; name: string }[];
}

/** A Workspace's rows with its stage lists: what a change of a Panel's stages is planned against ("MCP structure tools: a connected app can't set a Panel's stages, view or filter", issue 2316). */
export type ReadableWorkspaceWithStages = ReadableWorkspace & { stageLists: StageList[] };

export type StructureRead =
  | { shown: 'names'; workspaces: StructureNames[] }
  | { shown: 'refused'; refusal: string }
  | {
      shown: 'place';
      /** The Workspace's rows: every Dashboard, Panel and Layout of it, and its stage lists. */
      workspace: ReadableWorkspace;
      stageLists: StageList[];
      /** The one Dashboard named, or null for the whole Workspace. */
      dashboardId: string | null;
    };

/** The most names a refusal lists, so an account with a great many is not told every one. */
export const MOST_NAMES_LISTED = 100;

const quoted = (name: string) => JSON.stringify(name);

/** What a scope found: one Workspace, one Dashboard, or the words that refuse it. */
export type PlaceFound = { ok: true; workspaceId: string; dashboardId: string | null } | { ok: false; refusal: string };

/** Every Workspace with its Dashboards, for a refusal: `Home: "Day to day", "Work"; Work: "Sales"`. */
export function describeNames(workspaces: readonly StructureNames[]): string {
  if (workspaces.length === 0) return 'There are no Workspaces yet.';
  let left = MOST_NAMES_LISTED;
  const groups = workspaces.map((one) => {
    const shown = one.dashboards.slice(0, Math.max(left, 0)).map((dashboard) => quoted(dashboard.name));
    left -= shown.length + 1;
    const more = one.dashboards.length - shown.length;
    return `${quoted(one.name)}: ${shown.length ? `${shown.join(', ')}${more > 0 ? ` and ${more} more` : ''}` : more > 0 ? `${more} ${more === 1 ? 'Dashboard' : 'Dashboards'} not listed` : 'no Dashboards'}`;
  });
  return `The Workspaces and their Dashboards are ${groups.join('; ')}.`;
}

/**
 * The one place `scope` names: an id, or a name of a Workspace or a Dashboard
 * (`Workspace ▸ Dashboard` for a Dashboard whose name another Workspace's shares).
 * **A name that matches none, or more than one, is refused, never guessed**, with
 * the Workspaces and Dashboards there are, or each match with its id.
 */
export function findPlace(workspaces: readonly StructureNames[], scope: string): PlaceFound {
  const given = scope.trim();
  const places = workspaces.flatMap((one) => [
    { workspaceId: one.id, dashboardId: null as string | null, id: one.id, name: one.name, form: `the Workspace ${quoted(one.name)}` },
    ...one.dashboards.map((dashboard) => ({
      workspaceId: one.id,
      dashboardId: dashboard.id as string | null,
      id: dashboard.id,
      name: dashboard.name,
      form: `the Dashboard ${quoted(`${one.name} ▸ ${dashboard.name}`)}`,
    })),
  ]);

  let matches = places.filter((place) => place.id === given);
  if (matches.length === 0) matches = places.filter((place) => foldName(place.name) === foldName(given));
  if (matches.length === 0 && given.includes('▸')) {
    const parts = given.split('▸').map((part) => part.trim());
    if (parts.length === 2) {
      const [workspace, dashboard] = parts as [string, string];
      matches = places.filter(
        (place) =>
          place.dashboardId !== null &&
          foldName(place.name) === foldName(dashboard) &&
          foldName(workspaces.find((one) => one.id === place.workspaceId)?.name ?? '') === foldName(workspace),
      );
    }
  }

  if (matches.length === 0) return { ok: false, refusal: `Nothing is called ${quoted(given)}. ${describeNames(workspaces)}` };
  if (matches.length > 1) {
    const forms = matches.map((place) => `${place.form} (id ${place.id})`);
    return {
      ok: false,
      refusal: `${quoted(given)} names several places: ${forms.join('; ')}. Name one by its id${matches.some((place) => place.dashboardId !== null) ? ', or a Dashboard as Workspace ▸ Dashboard' : ''}.`,
    };
  }
  const found = matches[0]!;
  return { ok: true, workspaceId: found.workspaceId, dashboardId: found.dashboardId };
}
