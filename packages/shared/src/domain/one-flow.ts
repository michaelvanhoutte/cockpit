import type { StoredPanelKind } from './panel.js';
import { panelTakesItems } from './panel.js';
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
