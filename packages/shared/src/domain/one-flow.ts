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
