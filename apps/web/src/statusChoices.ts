import { endingOfPick, endingPick, isStatus, statusGroupName, statusLabel, type ItemStatus, type StageGroup, type StatusPick } from '@cockpit/shared';

/**
 * What every Status menu offers, one list for the row's menu, its ✓'s
 * right-click, the form's line and chips and the selection bar ("Board view:
 * an Item's step in a process can't be recorded", issue 1895): To do, the
 * stages of the Panels the Item is filed on - or plain In progress where it has
 * none - then Done, or the endings of those Panels in its place. With two lists, each sits under its Panel's name.
 */

export const STATUS_NAMES: Record<ItemStatus, string> = {
  to_do: 'To do',
  in_progress: 'In progress',
  done: 'Done',
};

/** One line of a Status menu: a choice, or the name of the Panel whose stages (or endings) follow. An ending is a choice under Done. */
export type StatusLine = { heading: string; ending?: true } | { pick: StatusPick; name: string; ending?: true };

/**
 * The lines in order. Endings replace *Done* as steps replace *In progress* ("Item status: let endings replace Done in
 * Status and the close question", issue 2138): a list's endings stand where Done does, choosing one closes the Item with it
 * and asks nothing, and plain Done is offered only where the Item's Panels have no ending.
 * The wait is a flag beside them, which each menu offers below them ("Board view: setting an Item waiting takes it out of In progress", issue 1893).
 */
export function statusLines(groups: readonly StageGroup[], endings: readonly StageGroup[] = []): StatusLine[] {
  const line = (pick: ItemStatus): StatusLine => ({ pick, name: STATUS_NAMES[pick] });
  const offered = endings.filter((group) => group.stages.length > 0);
  return [
    line('to_do'),
    ...(groups.length === 0
      ? [line('in_progress')]
      : groups.flatMap((group) => [
          ...(group.panel ? [{ heading: group.panel }] : []),
          ...group.stages.map((stage) => ({ pick: stage.id, name: stage.name })),
        ])),
    ...(offered.length === 0
      ? [line('done')]
      : offered.flatMap((group): StatusLine[] => [
          ...(group.panel ? [{ heading: group.panel, ending: true as const }] : []),
          ...group.stages.map((ending) => ({ pick: endingPick(ending.id), name: ending.name, ending: true as const })),
        ])),
  ];
}

/** What a Status control says a pick is, as every screen names a status (`statusLabel`, issue 2135): a stage or an ending by its name, a deleted one marked, and a status by its group. */
export function pickName(pick: StatusPick, lists: Parameters<typeof statusLabel>[1]): string {
  if (isStatus(pick)) return statusGroupName(pick);
  const ending = endingOfPick(pick);
  if (ending !== null) return statusLabel({ status: 'done', ending }, lists);
  return statusLabel({ status: 'in_progress', stage: pick }, lists);
}

/**
 * The pick a Status menu ticks: the one it stands at, or plain In progress
 * where it stands at a stage the menu does not offer, as when its Panel's
 * stages were set to none - so choosing that tick changes nothing.
 */
export function tickedPick(pick: StatusPick, lines: readonly StatusLine[]): StatusPick {
  if (isStatus(pick) || lines.some((line) => 'pick' in line && line.pick === pick)) return pick;
  // Closed with an ending the menu does not offer (its Panel's was deleted), or closed plain where the menu has endings in place of Done: Done, which the menu may not list, so nothing is ticked.
  return endingOfPick(pick) !== null ? 'done' : 'in_progress';
}
