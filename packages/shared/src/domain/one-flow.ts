import type { StoredPanelKind } from './panel.js';
import { panelTakesItems } from './panel.js';
import { itemLabel } from './item.js';
import type { StageList } from './stages.js';

/**
 * One flow per Item ("One flow per Item: a child keeps a stage it doesn't
 * follow on the board", issue 1991, under "Board view: an Item can look as if
 * it follows several stage flows…", issue 1989): **a child has no stage, and a
 * stage is held only where a Panel the Item is filed on offers it.** One pure
 * answer the account store runs inside each change that nests an Item or takes
 * it off a Panel, and the app can run to ask before it sends.
 */

/** What the rule needs to know about one Item and one stage. */
export interface OneFlowFacts {
  /** The stage in question: the one the Item holds, or the one being set. */
  stageId: string | null;
  /** The list holding that stage, a deleted stage included; null where no list does. */
  stageListId: string | null;
  /** The labels of the Items it is inside; none where it is a top-level Item. */
  parents: readonly string[];
  /** The lists its Panels offer: each Panel it is filed on that takes Items and has stages. */
  offeredListIds: readonly string[];
}

/** Whether an Item's stage is to be cleared: it is inside another Item, or no Panel it is filed on offers the stage's list. */
export function oneFlowClears(facts: OneFlowFacts): boolean {
  if (facts.stageId === null) return false;
  if (facts.parents.length > 0) return true;
  return facts.stageListId === null || !facts.offeredListIds.includes(facts.stageListId);
}

/** Why a stage may not be set on an Item, in words an agent can pass on; null where it may. */
export function stageRefusal(label: string, facts: OneFlowFacts): string | null {
  if (facts.stageId === null || !oneFlowClears(facts)) return null;
  if (facts.parents.length > 0) {
    return `${label} is inside ${facts.parents.join(' and ')}, and an Item inside another has no stage.`;
  }
  return `${label} is on no Panel that offers that stage.`;
}

/** The id of the list holding a stage, found among a Workspace's lists, a deleted stage included; null where none does. */
export function listHoldingStage(stageId: string, lists: readonly StageList[]): string | null {
  return lists.find((list) => list.stages.some((stage) => stage.id === stageId))?.id ?? null;
}

/** The stage lists the Panels an Item is filed on offer: a Filter panel gathers and takes none, a Panel with no stages adds none. */
export function offeredListIdsOf(filedOn: readonly { kind: StoredPanelKind; stageListId: string | null }[]): string[] {
  return [...new Set(filedOn.flatMap((panel) => (panelTakesItems(panel) && panel.stageListId ? [panel.stageListId] : [])))];
}

/**
 * Where a reopened Item lands ("Item status: a closed Item keeps the stage it left from…", issue 2136): the stage it
 * is In progress at, or null for plain In progress or To do, which `started` tells apart. One answer the account store
 * writes and the app draws ahead.
 *
 * - **A step named** that is live and offered by a Panel the Item is filed on: that step, and started.
 * - **Otherwise a started Item** lands at the first live step of the list its Panels offer, or at plain In progress
 *   where it follows no list, is inside another Item, or every step of its list is deleted.
 * - **Otherwise an Item never started** is To do.
 *
 * A step named that has since been deleted is no step named, so it lands at the first live one.
 */
export function reopenLanding(facts: {
  /** Whether the Item had been started before it closed. */
  started: boolean;
  /** The step the reopen names, if any. */
  named: string | null | undefined;
  /** The Workspace's stage lists. */
  lists: readonly StageList[];
  /** The lists its Panels offer (`offeredListIdsOf`). */
  offeredListIds: readonly string[];
  /** Whether it is inside another Item, which has no stage. */
  inside: boolean;
}): { started: boolean; stageId: string | null } {
  const offered = facts.inside ? [] : facts.lists.filter((list) => facts.offeredListIds.includes(list.id));
  if (facts.named && offered.some((list) => list.stages.some((stage) => stage.id === facts.named && !stage.deleted))) {
    return { started: true, stageId: facts.named };
  }
  if (!facts.started) return { started: false, stageId: null };
  const first = offered.flatMap((list) => list.stages.filter((stage) => !stage.deleted))[0];
  return { started: true, stageId: first?.id ?? null };
}

/** What the rule needs to know about a Panel an Item is, or is to be, filed on. */
export interface FlowPanel {
  id: string;
  name: string;
  kind: StoredPanelKind;
  stageListId?: string | null | undefined;
}

/** The list a Panel's filing follows: its own, where it takes Items and has stages; null where it is no flow. */
export function flowListOf(panel: { kind: StoredPanelKind; stageListId?: string | null | undefined }): string | null {
  return panelTakesItems(panel) ? (panel.stageListId ?? null) : null;
}

/**
 * The second half of the rule ("One flow per Item: an Item can sit on two
 * boards with different stages", issue 1992): **an Item is filed on staged
 * Panels of one list at most.** Panels sharing a list count as one, and a Panel
 * without stages is no flow.
 *
 * Why filing an Item on `arriving` is refused, in words a person or an agent can
 * act on, or null where it keeps the Item on one list. `held` are the Panels it
 * stays on. Names both Panels, and says to move where the Item is already on one.
 */
export function secondListRefusal(label: string, held: readonly FlowPanel[], arriving: readonly FlowPanel[]): string | null {
  const first = held.find((panel) => flowListOf(panel) !== null);
  const heldLists = held.map(flowListOf);
  if (first) {
    // A Panel it is on already is no arrival: a reorder on it, or filing it there again, changes no list.
    const other = arriving.find((panel) => !held.some((one) => one.id === panel.id) && flowListOf(panel) !== null && !heldLists.includes(flowListOf(panel)));
    if (other) return `${label} follows ${first.name}'s stages, and an Item can be on one board with stages only. Move it to ${other.name} instead.`;
  }
  const staged = arriving.filter((panel) => flowListOf(panel) !== null);
  const one = staged[0];
  const two = one ? staged.find((panel) => flowListOf(panel) !== flowListOf(one)) : undefined;
  if (one && two) return `${one.name} and ${two.name} follow different stages, and an Item can be on one board with stages only. Name one of them.`;
  return null;
}

/**
 * What the app asks before it sends ("One flow per Item: dropping an Item on
 * another stage list can't say why Add isn't offered", issue 1994): the Panels of
 * `held` that follow another list than `target` does, which a move onto `target`
 * must take it off and an add may not keep. None where `target` is no flow.
 */
export function panelsOfOtherLists<P extends { kind: StoredPanelKind; stageListId?: string | null | undefined }>(held: readonly P[], target: { kind: StoredPanelKind; stageListId?: string | null | undefined }): P[] {
  const list = flowListOf(target);
  if (list === null) return [];
  return held.filter((panel) => {
    const own = flowListOf(panel);
    return own !== null && own !== list;
  });
}

/**
 * Why *Add* is not offered for an Item dropped on `target`, in words under the
 * greyed button, or null where it is: *Offsite follows Quiz's stages, and an
 * Item can be on one board with stages only.* `held` are the Panels it is on.
 */
export function addGreyedReason(label: string, held: readonly FlowPanel[], target: FlowPanel): string | null {
  const other = panelsOfOtherLists(held, target)[0];
  return other ? `${label} follows ${other.name}'s stages, and an Item can be on one board with stages only.` : null;
}

/**
 * The ids of the Panels, among `panels`, that an Item filed on `held` may not be
 * added to: those following another list than the one it is already on. None for
 * an Item on no staged Panel.
 */
export function panelsAddWouldRefuse(held: readonly FlowPanel[], panels: readonly FlowPanel[]): string[] {
  const own = held.map(flowListOf).find((list) => list !== null) ?? null;
  if (own === null) return [];
  return panels.filter((panel) => flowListOf(panel) !== null && flowListOf(panel) !== own).map((panel) => panel.id);
}

/** A filing a Panel's new stage list would leave an Item on two lists with: the Item, and the other Panel it is on. */
export interface FilingOffTheList {
  itemId: string;
  label: string;
  panelId: string;
  panelName: string;
}

/**
 * The filings that giving `panelId` the list `stageListId` would leave on a second
 * list ("One flow per Item", issue 1994, as the store works them out for the save
 * in issue 1992): each Item filed on the Panel that is also on a staged Panel
 * following another list. None where the Panel is to have no list. Read from the
 * Workspace the screen holds, so the save can ask first and name them.
 */
export function filingsOffTheListOf(input: {
  panelId: string;
  stageListId: string | null;
  filings: readonly { itemId: string; panelId: string }[];
  panels: readonly FlowPanel[];
  items: readonly { id: string; title: string }[];
}): FilingOffTheList[] {
  if (input.stageListId === null) return [];
  const panels = new Map(input.panels.map((panel) => [panel.id, panel]));
  const titles = new Map(input.items.map((item) => [item.id, itemLabel(item)]));
  const here = new Set(input.filings.filter((filing) => filing.panelId === input.panelId).map((filing) => filing.itemId));
  return input.filings.flatMap((filing) => {
    const other = panels.get(filing.panelId);
    if (!here.has(filing.itemId) || !other || other.id === input.panelId) return [];
    const list = flowListOf(other);
    if (list === null || list === input.stageListId) return [];
    return [{ itemId: filing.itemId, label: titles.get(filing.itemId) ?? 'An Item', panelId: other.id, panelName: other.name }];
  });
}

/**
 * The question Save asks before it takes filings off: *4 Items here also follow
 * Psycholoog's stages. Take them off Psycholoog?* Null where there are none.
 */
export function takesOffQuestion(filings: readonly FilingOffTheList[]): string | null {
  if (filings.length === 0) return null;
  const items = [...new Map(filings.map((one) => [one.itemId, one.label])).entries()];
  const panels = [...new Set(filings.map((one) => one.panelName))];
  const they = items.length === 1;
  const whose = panels.length === 1 ? `${panels[0]}'s stages` : `the stages of ${panels.slice(0, -1).join(', ')} and ${panels.at(-1)}`;
  const off = panels.length === 1 ? panels[0]! : `${panels.slice(0, -1).join(', ')} and ${panels.at(-1)}`;
  return `${they ? items[0]![1] : `${items.length} Items`} here also ${they ? 'follows' : 'follow'} ${whose}. Take ${they ? 'it' : 'them'} off ${off}?`;
}

/**
 * The Panels a filing nobody typed keeps (a connector's pull, a repeat's new
 * copy, Merge, enrichment's filing): the staged Panels of the first list named,
 * in order, and every Panel without stages. Never refused, so the Panels left
 * are returned for the caller to say. `held` are the Panels the Item is already
 * on, whose list comes before any named.
 */
export function panelsAnAutomaticFilingKeeps<P extends { kind: StoredPanelKind; stageListId?: string | null | undefined }>(panels: readonly P[], held: readonly { kind: StoredPanelKind; stageListId?: string | null | undefined }[] = []): { kept: P[]; skipped: P[] } {
  let list = held.map(flowListOf).find((id) => id !== null) ?? null;
  const kept: P[] = [];
  const skipped: P[] = [];
  for (const panel of panels) {
    const own = flowListOf(panel);
    if (own === null) kept.push(panel);
    else if (list === null || list === own) {
      list = own;
      kept.push(panel);
    } else skipped.push(panel);
  }
  return { kept, skipped };
}

/**
 * The third part of the rule's first half ("One flow per Item: children on a
 * board look as if they follow its stages", issue 1993): **what a change would
 * clear, worked out before it is sent**, so the app asks first and draws the
 * stage gone at once, as the store will clear it (`oneFlowClears`).
 */

/** One Item that loses its stage to a change, and the stage and Panel it loses it on. */
export interface StageLoss {
  itemId: string;
  label: string;
  stageId: string;
  /** The stage's name. */
  stage: string;
  /** The Panel it was following the stage on, or null where none is named. */
  panel: string | null;
}

/** A change to filings, parents or Panels, as far as it moves a stage. */
export type StageChange =
  /** Put inside a parent, or given one. */
  | { kind: 'inside'; parent: string }
  /** Taken off `leaves` ('every' for all of them) and put on `arrives`. */
  | { kind: 'filing'; leaves: readonly string[] | 'every'; arrives?: readonly string[] }
  /** A Panel given another list, or none. */
  | { kind: 'panel-stages'; panelId: string; stageListId: string | null }
  /** Panels deleted: one, or every Panel of a Dashboard that is. */
  | { kind: 'panel-gone'; panelIds: readonly string[] };

/** What `stageLosses` reads, all of it from the Workspace the screen holds. */
export interface StageLossInput {
  /** The Items the change touches. */
  itemIds: readonly string[];
  items: readonly { id: string; title: string; stageId?: string | null; startedAt?: string | null; completedAt?: string | null }[];
  filings: readonly { itemId: string; panelId: string }[];
  panels: readonly FlowPanel[];
  stageLists: readonly StageList[];
  /** The parent links, as the Workspace holds them. */
  children: readonly { parentId: string; childId: string }[];
  change: StageChange;
}

/**
 * The open Items among `itemIds` that lose the stage they hold to this change,
 * in the order given. A finished Item is not asked about: it holds no stage, and
 * one stored by a row closed before closing cleared it is never read.
 */
export function stageLosses(input: StageLossInput): StageLoss[] {
  const { change } = input;
  const byId = new Map(input.items.map((item) => [item.id, item]));
  const panels = new Map(input.panels.map((panel) => [panel.id, panel]));
  const losses: StageLoss[] = [];
  for (const itemId of new Set(input.itemIds)) {
    const item = byId.get(itemId);
    if (!item?.stageId || item.completedAt) continue;
    const parents = input.children.filter((row) => row.childId === itemId).map((row) => row.parentId);
    const before = input.filings.filter((filing) => filing.itemId === itemId).flatMap((filing) => panels.get(filing.panelId) ?? []);
    let after: FlowPanel[] = before;
    if (change.kind === 'filing') {
      after = change.leaves === 'every' ? [] : before.filter((panel) => !(change.leaves as readonly string[]).includes(panel.id));
      for (const arriving of change.arrives ?? []) {
        const panel = panels.get(arriving);
        if (panel && !after.some((one) => one.id === panel.id)) after = [...after, panel];
      }
    } else if (change.kind === 'panel-gone') {
      after = before.filter((panel) => !change.panelIds.includes(panel.id));
    } else if (change.kind === 'panel-stages') {
      after = before.map((panel) => (panel.id === change.panelId ? { ...panel, stageListId: change.stageListId } : panel));
      if (!before.some((panel) => panel.id === change.panelId)) continue;
    }
    const stageListId = listHoldingStage(item.stageId, input.stageLists);
    const facts = (filedOn: readonly FlowPanel[], inside: readonly string[]): OneFlowFacts => ({
      stageId: item.stageId!,
      stageListId,
      parents: inside,
      offeredListIds: offeredListIdsOf(filedOn.map((panel) => ({ kind: panel.kind, stageListId: panel.stageListId ?? null }))),
    });
    const now = oneFlowClears(facts(before, parents));
    const next = oneFlowClears(facts(after, change.kind === 'inside' ? [...parents, change.parent] : parents));
    // Already without a stage the store would keep: not this change's to ask about.
    if (!next || now) continue;
    const stage = input.stageLists.flatMap((list) => list.stages).find((one) => one.id === item.stageId);
    const on = before.find((panel) => flowListOf(panel) !== null && flowListOf(panel) === stageListId);
    losses.push({ itemId, label: itemLabel(item), stageId: item.stageId, stage: stage?.name ?? 'its stage', panel: on?.name ?? null });
  }
  return losses;
}

/** *Offsite*, *Offsite and Plan*, *Offsite, Plan and Quiz*, or *4 Items*: who a sentence is about. */
function whoIs(losses: readonly StageLoss[]): string {
  const names = losses.map((loss) => loss.label);
  if (names.length > 3) return `${names.length} Items`;
  return names.length < 2 ? names.join('') : `${names.slice(0, -1).join(', ')} and ${names.at(-1)}`;
}

/** The stages they hold, each once, in the order they are named. */
function stagesOf(losses: readonly StageLoss[]): string {
  return [...new Set(losses.map((loss) => loss.stage))].join(', ');
}

/**
 * The line a change that clears these stages says first, or null where it clears none: the app's, and the
 * assistant's card says the same of a list that would clear them.
 * - `inside`: *Putting Offsite inside Categorie: Natuur clears its stage Beslist.*
 * - `leaves`: *Offsite leaves Beslist on Quiz.*
 * - `panel-gone`: *Offsite loses its stage Beslist.*
 * - `panel-stages`: what Save asks, naming the count.
 */
export function stageLossLine(
  losses: readonly StageLoss[],
  how: { kind: 'inside'; parent: string } | { kind: 'leaves' } | { kind: 'panel-gone' } | { kind: 'panel-stages'; panel: string },
): string | null {
  const [only, ...rest] = losses;
  if (!only) return null;
  const one = rest.length === 0;
  switch (how.kind) {
    case 'inside':
      return one
        ? `Putting ${only.label} inside ${how.parent} clears its stage ${only.stage}.`
        : `Putting ${whoIs(losses)} inside ${how.parent} clears their stages (${stagesOf(losses)}).`;
    case 'leaves':
      return one
        ? `${only.label} leaves ${only.stage}${only.panel ? ` on ${only.panel}` : ''}.`
        : `${whoIs(losses)} leave their stages (${stagesOf(losses)}).`;
    case 'panel-gone':
      return one ? `${only.label} loses its stage ${only.stage}.` : `${losses.length} Items lose their stages (${stagesOf(losses)}).`;
    case 'panel-stages':
      return one
        ? `Saving these Stages clears the stage ${only.stage} of ${only.label} on ${how.panel}.`
        : `Saving these Stages clears the stages of ${losses.length} Items on ${how.panel} (${stagesOf(losses)}).`;
  }
}
