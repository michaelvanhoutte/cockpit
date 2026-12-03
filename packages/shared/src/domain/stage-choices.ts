import type { Filing, Panel } from './panel.js';
import { panelGathers } from './panel.js';
import type { Stage, StageList } from './stages.js';
import { NO_ENDING } from './dashboard-filter.js';
import { itemStatus, type Item, type ItemStatus } from './item.js';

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
  /** The Items that are inside another Item, which has no stage to choose ("One flow per Item", issue 1993). */
  inside?: ReadonlySet<string>,
): StageGroup[] {
  if (lists.length === 0 || inside?.has(itemId)) return [];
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
 * The endings an Item's closing offers ("Endings: closing an Item records
 * nothing about how it ended", issue 1956), found as its stages are: the live
 * endings of the Panels it is filed on, a list once, under its Panel's name
 * where there are two lists with endings, none at all where no list has any.
 * No groups means closing asks nothing.
 */
export function endingChoicesOf(
  itemId: string,
  filings: readonly Pick<Filing, 'itemId' | 'panelId'>[],
  panels: readonly Pick<Panel, 'id' | 'name' | 'kind' | 'stageListId'>[],
  lists: readonly StageList[],
  /** The Items that are inside another Item, whose Status offers plain Done and no ending ("Item status: let endings replace Done in Status and the close question", issue 2138). */
  inside?: ReadonlySet<string>,
): StageGroup[] {
  if (lists.length === 0 || inside?.has(itemId)) return [];
  const filedOn = new Set(filings.filter((filing) => filing.itemId === itemId).map((filing) => filing.panelId));
  const seen = new Set<string>();
  const groups: StageGroup[] = [];
  for (const panel of panels) {
    const listId = panel.stageListId;
    if (!listId || seen.has(listId) || !filedOn.has(panel.id) || panelGathers(panel)) continue;
    seen.add(listId);
    const list =lists.find((one) => one.id === listId);
    const endings = (list?.endings ?? []).filter((ending) => !ending.deleted);
    if (endings.length > 0) groups.push({ panel: panel.name, stages: endings.map(({ id, name }) => ({ id, name })) });
  }
  return groups.length === 1 ? [{ ...groups[0]!, panel: null }] : groups;
}

/** How a close that can ask goes ahead: plain, with the one ending there is, or by asking among several. */
export type CloseAs = { how: 'plain' } | { how: 'with'; endingId: string } | { how: 'ask'; groups: StageGroup[] };

/**
 * How closing goes where it can ask ("Item status: let endings replace Done in Status and the close question", issue 2138):
 * plain where the Item's Panels offer no ending, with the ending where they offer exactly one, and *How did it end?*
 * where they offer several, with no plain choice among them. The one rule the row's tick and Inbox key ask; `choices`
 * are the endings the Item's Panels offer, or what every picked Item shares.
 */
export function closeAs(choices: readonly StageGroup[]): CloseAs {
  const endings = choices.flatMap((group) => group.stages);
  if (endings.length === 0) return { how: 'plain' };
  if (endings.length === 1) return { how: 'with', endingId: endings[0]!.id };
  return { how: 'ask', groups: [...choices] };
}

/** Whether an ending is one of these choices: the only endings a close is accepted with. */
export function endingIsOffered(endingId: string, choices: readonly StageGroup[]): boolean {
  return choices.some((group) => group.stages.some((ending) => ending.id === endingId));
}

/** An ending's name, found in any of the Workspace's lists, a deleted one's marked *(deleted)*; null where none holds it. */
export function endingNamed(endingId: string | null | undefined, lists: readonly StageList[] | undefined): string | null {
  if (!endingId) return null;
  for (const list of lists ?? []) {
    const ending = (list.endings ?? []).find((one: Stage) => one.id === endingId);
    if (ending) return ending.deleted ? `${ending.name} (deleted)` : ending.name;
  }
  return null;
}

/**
 * What a closed Item's pill says: *Rejected · 21 Nov*, and plain *Done* where it
 * has no ending. It names no stage: a closed Item holds none, and a row closed
 * before that rule that still stores one says nothing of it. `day` is the day it
 * closed, as the row words dates.
 */
export function closedPillText(closed: { ending: string | null; day: string }): string {
  if (closed.ending === null) return 'Done';
  return `${closed.ending} · ${closed.day}`;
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

const GROUP_NAMES: Record<ItemStatus, string> = { to_do: 'To do', in_progress: 'In progress', done: 'Done' };

/** The name of a group: *To do*, *In progress* or *Done*. */
export function statusGroupName(group: ItemStatus): string {
  return GROUP_NAMES[group];
}

/** What a status label reads from: the group an Item is in and the one step it holds, as `StatusState` and an Item both carry them. */
export interface StatusFacts {
  status: ItemStatus;
  stage?: string | null | undefined;
  ending?: string | null | undefined;
}

function stageLabel(stageId: string | null | undefined, lists: readonly StageList[] | undefined): string | null {
  if (!stageId) return null;
  for (const list of lists ?? []) {
    const stage = list.stages.find((one) => one.id === stageId);
    if (stage) return stage.deleted ? `${stage.name} (deleted)` : stage.name;
  }
  return null;
}

/**
 * An Item's status as every screen and connected app names it ("Item status: a closed Item's ending shows nowhere but a
 * hidden All items column", issue 2135): its most specific step. Its stage while In progress (*Interview*), its ending once
 * closed (*Cancelled*), either marked *(deleted)* as the board marks it, and plain *To do*, *In progress* or *Done* where it
 * has no step the lists still name. A closed Item's stored stage is never read: a stage is a way of being In progress.
 * Its group, which the Status filter matches on, is `status` itself (`itemStatus`).
 */
export function statusLabel(facts: StatusFacts, lists: readonly StageList[] | undefined): string {
  if (facts.status === 'done') return endingNamed(facts.ending, lists) ?? GROUP_NAMES.done;
  if (facts.status === 'in_progress') return stageLabel(facts.stage, lists) ?? GROUP_NAMES.in_progress;
  return GROUP_NAMES.to_do;
}

/** `statusLabel` for an Item, read from the facts it stores. */
export function itemStatusLabel(
  item: Pick<Item, 'startedAt' | 'completedAt' | 'stageId' | 'endingId'>,
  lists: readonly StageList[] | undefined,
): string {
  return statusLabel({ status: itemStatus(item), stage: item.stageId, ending: item.endingId }, lists);
}

/** One choice of *All items*' Ending filter: the ending ids it stands for, one when only one list has an ending of that name. */
export type EndingChoice = { value: string; label: string; ids: string[] };

/**
 * What *All items*' Ending filter offers ("Endings: All items and connected apps can't see how an Item ended", issue 1957):
 * every live ending of the Workspace's lists, one choice for the endings of that name across lists, a deleted one only
 * while an Item closed with it is held or it is already chosen (marked *(deleted)*, so the choice made stays on show
 * and can be undone), and *Done, no ending* last. None at all where no list has an ending, so a Workspace without
 * endings keeps the filter it has today.
 */
export function endingFilterChoices(
  lists: readonly StageList[] | undefined,
  items: readonly { endingId?: string | null }[],
  chosen: readonly string[] = [],
): EndingChoice[] {
  const kept = new Set([...items.flatMap((item) => (item.endingId ? [item.endingId] : [])), ...chosen]);
  const choices = new Map<string, EndingChoice>();
  for (const list of lists ?? []) {
    for (const ending of list.endings ?? []) {
      if (ending.deleted && !kept.has(ending.id)) continue;
      const label = ending.deleted ? `${ending.name} (deleted)` : ending.name;
      const choice = choices.get(label);
      if (!choice) choices.set(label, { value: ending.id, label, ids: [ending.id] });
      else if (!choice.ids.includes(ending.id)) choice.ids.push(ending.id);
    }
  }
  // A choice already made keeps its control, even where no list has an ending left, so it can always be undone.
  return choices.size > 0 || chosen.length > 0 ? [...choices.values(), { value: NO_ENDING, label: 'Done, no ending', ids: [NO_ENDING] }] : [];
}

/** Whether a choice is pressed: any ending it stands for is in the filter's `endings`, as the filter itself keeps an Item closed with any. */
export function endingChosen(chosen: readonly string[], choice: EndingChoice): boolean {
  return choice.ids.some((id) => chosen.includes(id));
}

/** The filter's `endings` with a choice pressed or unpressed, all the endings it stands for together. */
export function pressEnding(chosen: readonly string[], choice: EndingChoice): string[] {
  const rest = chosen.filter((id) => !choice.ids.includes(id));
  return endingChosen(chosen, choice) ? rest : [...rest, ...choice.ids];
}
