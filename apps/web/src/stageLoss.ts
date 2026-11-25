import {
  addGreyedReason,
  itemLabel,
  listHoldingStage,
  panelsAddWouldRefuse,
  panelsOfOtherLists,
  offeredListIdsOf,
  oneFlowClears,
  stageLosses,
  uuidv7,
  type StageChange,
  type StageLoss,
  type WorkspaceSnapshot,
} from '@cockpit/shared';
import type { CommandArgs } from './api/queries';
import { howToFileSelected } from './filing';
import type { PanelStages } from '@cockpit/shared/stages';

/**
 * The web half of the one-flow rule ("One flow per Item: children on a board
 * look as if they follow its stages", issue 1993): what a change would clear,
 * said before it is sent, drawn at once when it is, and set again by Undo. The
 * answer itself is `stageLosses` and `oneFlowClears` in the shared package, which
 * the account store runs too.
 */

/** What the screen holds that the rule reads. */
interface Held {
  readonly items: readonly WorkspaceSnapshot['items'][number][];
  readonly filings: readonly WorkspaceSnapshot['filings'][number][];
  readonly panels: readonly WorkspaceSnapshot['panels'][number][];
  readonly children?: readonly NonNullable<WorkspaceSnapshot['children']>[number][] | undefined;
  readonly stageLists?: readonly NonNullable<WorkspaceSnapshot['stageLists']>[number][] | undefined;
}

/** The Items among these that lose their stage to the change, read from the Workspace as the screen holds it. */
export function lossesOf(held: Held | undefined, itemIds: readonly string[], change: StageChange): StageLoss[] {
  if (!held) return [];
  return stageLosses({
    itemIds,
    items: held.items,
    filings: held.filings,
    panels: held.panels,
    stageLists: held.stageLists ?? [],
    children: held.children ?? [],
    change,
  });
}

/**
 * The Items of a selection that lose their stage when moved to `target` from the Panels of the Dashboard it was picked on
 * (`howToFileSelected`): what the bar's Move to… and a dropped selection ask about, and none for the ones added.
 */
export function selectionLosses(held: Held | undefined, chosen: readonly { id: string }[], target: string | null, pickedOn: string | null): StageLoss[] {
  if (!held) return [];
  return chosen.flatMap((item) => {
    const how = howToFileSelected(held.filings, held.panels, pickedOn, target, item.id, otherListPanelIds(held, item.id, target));
    return how.how === 'add' ? [] : lossesOf(held, [item.id], { kind: 'filing', leaves: how.fromPanelIds ?? 'every', arrives: target ? [target] : [] });
  });
}

/** The Panels an Item is filed on, as this copy holds them. */
function panelsOf(held: Pick<Held, 'filings' | 'panels'>, itemId: string) {
  const filedOn = new Set(held.filings.filter((filing) => filing.itemId === itemId).map((filing) => filing.panelId));
  return held.panels.filter((panel) => filedOn.has(panel.id));
}

/** The Panels *Also show on…* leaves out for an Item: those following another list than the one it is on. */
export function cannotAddOn(held: Pick<Held, 'filings' | 'panels'> | undefined, itemId: string): string[] {
  return held ? panelsAddWouldRefuse(panelsOf(held, itemId), held.panels) : [];
}

/** The Panels an Item is on that follow another list than `target`: a move onto it leaves them, whichever Dashboard they are on ("One flow per Item", issue 1994). */
export function otherListPanelIds(held: Pick<Held, 'filings' | 'panels'> | undefined, itemId: string, target: string | null): string[] {
  const to = target && held ? held.panels.find((panel) => panel.id === target) : undefined;
  return held && to ? panelsOfOtherLists(panelsOf(held, itemId), to).map((panel) => panel.id) : [];
}

/**
 * The Panels a move of an Item onto `target` takes it off: those named in `leaving`, and every Panel it is on that follows
 * another list than `target`. Absent where `leaving` is, which takes it off every Panel already.
 */
export function leavingWithOtherLists(held: Held | undefined, itemId: string, target: string | null, leaving: readonly string[] | undefined): string[] | undefined {
  if (!leaving) return undefined;
  return [...new Set([...leaving, ...otherListPanelIds(held, itemId, target)])];
}

/**
 * Why *Add* is not offered for these Items dropped on `target`, naming the first it applies to; null where it is offered
 * for every one of them.
 */
export function addGreyedFor(held: Held | undefined, items: readonly { id: string; title: string }[], target: string): string | null {
  const to = held?.panels.find((panel) => panel.id === target);
  if (!held || !to) return null;
  for (const item of items) {
    const reason = addGreyedReason(itemLabel(item), panelsOf(held, item.id), to);
    if (reason) return reason;
  }
  return null;
}

/** The Panels of a Dashboard, and the Items filed on them: what its deletion takes the stage from, drawn and asked about alike. */
export function onDashboard(held: Pick<Held, 'filings' | 'panels'>, dashboardId: string): { panelIds: string[]; itemIds: string[] } {
  const panelIds = held.panels.filter((panel) => panel.dashboardId === dashboardId).map((panel) => panel.id);
  const itemIds = [...new Set(held.filings.filter((filing) => panelIds.includes(filing.panelId)).map((filing) => filing.itemId))];
  return { panelIds, itemIds };
}

/** The list a Panel follows once these stages are saved on it: none, the one a list of its own is written over, or the one another Panel names. */
export function stageListAfterSaving(stages: PanelStages, panels: readonly { id: string; stageListId?: string | null | undefined }[]): string | null {
  if (stages.use === 'own') return stages.listId;
  if (stages.use === 'same') return panels.find((panel) => panel.id === stages.panelId)?.stageListId ?? null;
  return null;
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
 * The line a change that clears these stages says first, or null where it clears none.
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

/**
 * The Workspace with these Items' stages cleared where the rule says they may not keep one, as the store clears them
 * inside the change that put an Item inside another or took it off a Panel. Drawn after such a change.
 */
export function withStagesSettled(snapshot: WorkspaceSnapshot, itemIds: ReadonlySet<string>): WorkspaceSnapshot {
  if (itemIds.size === 0 || !snapshot.items.some((item) => itemIds.has(item.id) && item.stageId)) return snapshot;
  const panels = new Map(snapshot.panels.map((panel) => [panel.id, panel]));
  // A copy saved before stage lists were sent knows no list a stage is held in: only being inside a parent is then known to clear it.
  const lists = snapshot.stageLists;
  const items = snapshot.items.map((item) => {
    if (!itemIds.has(item.id) || !item.stageId) return item;
    const filedOn = snapshot.filings.filter((filing) => filing.itemId === item.id).flatMap((filing) => panels.get(filing.panelId) ?? []);
    const parents = (snapshot.children ?? []).filter((row) => row.childId === item.id).map((row) => row.parentId);
    if (!lists) return parents.length > 0 ? { ...item, stageId: null } : item;
    const clears = oneFlowClears({
      stageId: item.stageId,
      stageListId: listHoldingStage(item.stageId, lists),
      parents,
      offeredListIds: offeredListIdsOf(filedOn.map((panel) => ({ kind: panel.kind, stageListId: panel.stageListId ?? null }))),
    });
    return clears ? { ...item, stageId: null } : item;
  });
  return { ...snapshot, items };
}

/**
 * The stages each of these Items held, set again: what an Undo does behind the change's own inverse, as a column
 * drop's Undo sets the status again. Each is a `set_started` at the stage it left.
 */
export function putStagesBack(
  send: (change: CommandArgs) => Promise<unknown>,
  workspaceId: string,
  losses: readonly StageLoss[],
): Promise<unknown> {
  return Promise.allSettled(
    losses.map((loss) =>
      send({
        name: 'set_started',
        payload: { commandId: uuidv7(), issuedAt: new Date().toISOString(), workspaceId, itemId: loss.itemId, started: true, stageId: loss.stageId },
      }),
    ),
  ).then((results) => {
    // Each is tried whatever the others answer; those refused (a stage deleted since) are counted in what the Undo says.
    const refused = results.filter((result) => result.status === 'rejected').length;
    if (refused > 0) throw new Error(`Undone, but ${refused === 1 ? 'a stage was' : `${refused} stages were`} not set again.`);
  });
}

/** An Undo that puts the change back, then the stages it cleared; the Undo itself where none was lost. */
export function andTheirStages(
  undo: () => Promise<unknown>,
  send: (change: CommandArgs) => Promise<unknown>,
  workspaceId: string,
  losses: readonly StageLoss[],
): () => Promise<unknown> {
  if (losses.length === 0) return undo;
  return async () => {
    const undone = await undo();
    await putStagesBack(send, workspaceId, losses);
    return undone;
  };
}
