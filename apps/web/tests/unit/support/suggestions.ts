import type { FilingSuggestion, FilingSureness } from '@cockpit/shared';

/** A suggestion to file the note as a task on a Panel, as the stored list holds it. */
export const taskOn = (panelId: string, sureness: FilingSureness = 'sure', reason = 'a reason', category: string | null = null): FilingSuggestion => ({
  kind: 'panel',
  panelId,
  category,
  reason,
  sureness,
});

/** A suggestion to put the note inside an Item as a sub-task. */
export const subTaskOf = (itemId: string, sureness: FilingSureness = 'sure', reason = 'a reason'): FilingSuggestion => ({
  kind: 'parent',
  itemId,
  reason,
  sureness,
});

/** A suggestion to merge the note into an Item as extra information. */
export const extraInfoFor = (itemId: string, sureness: FilingSureness = 'sure', reason = 'a reason'): FilingSuggestion => ({
  kind: 'merge',
  itemId,
  reason,
  sureness,
});
