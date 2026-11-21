import type { ItemStatus } from './item.js';

/**
 * Where an Item stands, and the two times beside its finish that the row's
 * commands act on: a start, and a wait for a reply. Done may or may not have
 * kept either. The wait is a flag beside the status, never one of its values.
 *
 * Shared by the Item's form and by a connected app's `update_item` ("MCP
 * changes and deletes: add update_item", issue 1811), so both compose the same
 * `set_done`, `set_started` and `wait_for_reply` for a status.
 */
export interface StatusState {
  status: ItemStatus;
  started: boolean;
  /** Whether it carries a wait for a reply ("Set an Item Waiting for reply", issue 1463), which Done keeps and which only *Stop waiting* or their reply ends. */
  waiting: boolean;
}

/** The commands a row sends, as the steps a status change is made of. */
export type StatusStep =
  | { name: 'set_done'; done: boolean }
  | { name: 'set_started'; started: boolean }
  | { name: 'wait_for_reply'; days: number }
  | { name: 'stop_waiting' };

/**
 * What a step leaves the Item as. `set_done` never touches the start time or
 * the wait, and undoing Done reads whichever the Item carries ("Mark an item In
 * progress, and see since when", issue 568); `set_started` sets the status and
 * leaves the wait alone, a wait leaves the start alone, and only `stop_waiting`
 * ends a wait ("Board view: setting an Item waiting takes it out of In
 * progress", issue 1893).
 */
export function afterStep(state: StatusState, step: StatusStep): StatusState {
  if (step.name === 'set_done') {
    if (step.done) return { ...state, status: 'done' };
    return { ...state, status: state.started ? 'in_progress' : 'to_do' };
  }
  if (step.name === 'wait_for_reply') return { ...state, waiting: true };
  if (step.name === 'stop_waiting') return { ...state, waiting: false };
  return { ...state, started: step.started, status: step.started ? 'in_progress' : 'to_do' };
}

/**
 * The commands that take an Item from one status to another, the row's own:
 * *In progress* keeps a start time the Item still carries and starts now where
 * it has none, *To do* clears it, neither touches a wait, and a finished Item
 * is reopened first because `set_started` and `wait_for_reply` refuse one.
 * Nothing for the status it already has.
 */
export function statusSteps(from: StatusState, to: ItemStatus): StatusStep[] {
  if (to === from.status) return [];
  const reopen: StatusStep[] = from.status === 'done' ? [{ name: 'set_done', done: false }] : [];
  const reopened = reopen.reduce(afterStep, from);
  if (to === 'done') return [{ name: 'set_done', done: true }];
  if (to === reopened.status) return reopen;
  return [...reopen, { name: 'set_started', started: to === 'in_progress' }];
}

/** *Stop waiting*: the wait ended and nothing else touched; nothing for an Item not waiting. A finished Item has nothing to stop, its wait being out of sight. */
export function stopWaitingSteps(from: StatusState): StatusStep[] {
  return from.waiting && from.status !== 'done' ? [{ name: 'stop_waiting' }] : [];
}

/** *Wait for reply…* or *Wait again…*: a finished Item reopened first, then one wait of `days`. */
export function waitSteps(from: StatusState, days: number): StatusStep[] {
  const reopen: StatusStep[] = from.status === 'done' ? [{ name: 'set_done', done: false }] : [];
  return [...reopen, { name: 'wait_for_reply', days }];
}
