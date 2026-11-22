import { isStatus, type ItemStatus, type StageGroup, type StatusPick } from '@cockpit/shared';

/**
 * What every Status menu offers, one list for the row's menu, its ✓'s
 * right-click, the form's line and chips and the selection bar ("Board view:
 * an Item's step in a process can't be recorded", issue 1895): To do, the
 * stages of the Panels the Item is filed on - or plain In progress where it has
 * none - then Done. With two lists, each sits under its Panel's name.
 */

export const STATUS_NAMES: Record<ItemStatus, string> = {
  to_do: 'To do',
  in_progress: 'In progress',
  done: 'Done',
};

/** One line of a Status menu: a choice, or the name of the Panel whose stages follow. */
export type StatusLine = { heading: string } | { pick: StatusPick; name: string };

/** The lines in order. The wait is a flag beside them, which each menu offers below them ("Board view: setting an Item waiting takes it out of In progress", issue 1893). */
export function statusLines(groups: readonly StageGroup[]): StatusLine[] {
  const line = (pick: ItemStatus): StatusLine => ({ pick, name: STATUS_NAMES[pick] });
  return [
    line('to_do'),
    ...(groups.length === 0
      ? [line('in_progress')]
      : groups.flatMap((group) => [
          ...(group.panel ? [{ heading: group.panel }] : []),
          ...group.stages.map((stage) => ({ pick: stage.id, name: stage.name })),
        ])),
    line('done'),
  ];
}

/** What a Status control says a pick is: a stage by its name, which `stageName` gives where the choices no longer hold it. */
export function pickName(pick: StatusPick, groups: readonly StageGroup[], stageName?: string | null): string {
  if (isStatus(pick)) return STATUS_NAMES[pick];
  for (const group of groups) for (const stage of group.stages) if (stage.id === pick) return stage.name;
  return stageName ?? STATUS_NAMES.in_progress;
}

/**
 * The pick a Status menu ticks: the one it stands at, or plain In progress
 * where it stands at a stage the menu does not offer, as when its Panel's
 * stages were set to none - so choosing that tick changes nothing.
 */
export function tickedPick(pick: StatusPick, lines: readonly StatusLine[]): StatusPick {
  if (isStatus(pick) || lines.some((line) => 'pick' in line && line.pick === pick)) return pick;
  return 'in_progress';
}
