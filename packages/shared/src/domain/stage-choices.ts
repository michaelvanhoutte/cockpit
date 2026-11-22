import type { Filing, Panel } from './panel.js';
import { panelGathers } from './panel.js';
import type { StageList } from './stages.js';

/**
 * An Item's stage choices ("Board view: an Item's step in a process can't be
 * recorded", issue 1895): the stages of the Panels it is filed on, never of the
 * Panel it is looked at on, so a row on a Filter panel offers what the same
 * row on its own Panel does. Kept apart from `stages.ts`, whose schemas the
 * app's first paint does not carry: this reads the Workspace's lists on trust.
 */

/** One list's live stages as Status offers them, under its Panel's name where the Item's Panels have more than one list. */
export interface StageGroup {
  panel: string | null;
  stages: { id: string; name: string }[];
}

/**
 * The stage groups an Item's Status offers, in the order the Workspace holds
 * its Panels: a list once however many of its Panels it is filed on, a Panel
 * with no stages adding nothing, and a deleted stage never offered. None at
 * all is plain To do · In progress · Done.
 */
export function stageChoicesOf(
  itemId: string,
  filings: readonly Pick<Filing, 'itemId' | 'panelId'>[],
  panels: readonly Pick<Panel, 'id' | 'name' | 'kind' | 'stageListId'>[],
  lists: readonly StageList[],
): StageGroup[] {
  if (lists.length === 0) return [];
  const filedOn = new Set(filings.filter((filing) => filing.itemId === itemId).map((filing) => filing.panelId));
  const seen = new Set<string>();
  const groups: StageGroup[] = [];
  for (const panel of panels) {
    const listId = panel.stageListId;
    if (!listId || seen.has(listId) || !filedOn.has(panel.id) || panelGathers(panel)) continue;
    seen.add(listId);
    const stages = (lists.find((list) => list.id === listId)?.stages ?? []).filter((stage) => !stage.deleted);
    if (stages.length > 0) groups.push({ panel: panel.name, stages: stages.map(({ id, name }) => ({ id, name })) });
  }
  return groups.length === 1 ? [{ ...groups[0]!, panel: null }] : groups;
}

/**
 * The stage choices every one of several Items shares, or none where any two
 * differ ("The selection bar offers stages only when every picked Item has the
 * same stage choices", a decision of "Dashboards: a Panel can't show
 * which step each Item is at", issue 1891).
 */
export function sharedStageChoices(each: readonly StageGroup[][]): StageGroup[] {
  const [first, ...rest] = each;
  if (!first) return [];
  const key = JSON.stringify(first);
  return rest.every((groups) => JSON.stringify(groups) === key) ? first : [];
}

/** A stage's name, found in any of the Workspace's lists, a deleted one's included; null where none holds it. */
export function stageNamed(stageId: string | null | undefined, lists: readonly StageList[] | undefined): string | null {
  if (!stageId) return null;
  for (const list of lists ?? []) {
    const stage = list.stages.find((one) => one.id === stageId);
    if (stage) return stage.name;
  }
  return null;
}
