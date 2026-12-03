import { ITEM_STATUSES, type ItemStatus } from './item.js';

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
  /** The stage it is at, which Done keeps and To do clears ("Board view: an Item's step in a process can't be recorded", issue 1895); absent reads as none. */
  stage?: string | null;
  /** How it ended, which only Done holds and reopening clears ("Endings: closing an Item records nothing about how it ended", issue 1956); absent reads as none. */
  ending?: string | null;
}

/** The commands a row sends, as the steps a status change is made of. `stage` on a start is the stage chosen, null for plain In progress, and absent to keep the one it has. `ending` on a Done is the ending chosen, absent for plain Done, and null to take one off a finished Item. `stage` on a reopen is the step it lands at, so one command reopens and starts it there; absent, the store lands it at its list's first live step. */
export type StatusStep =
  | { name: 'set_done'; done: boolean; ending?: string | null; stage?: string }
  | { name: 'set_started'; started: boolean; stage?: string | null }
  | { name: 'wait_for_reply'; days: number }
  | { name: 'stop_waiting'; replyDays?: number };

/**
 * What a step leaves the Item as. `set_done` never touches the start time or
 * the wait, and undoing Done reads whichever the Item carries
 * ("Mark an item In progress, and see since when", issue 568); it clears the
 * stage on a close, and a reopen puts the one it names, or none, which the store
 * settles to the list's first live step ("Item status: a closed Item keeps the
 * stage it left from…", issue 2136); `set_started`
 * sets the status and the stage and leaves the wait alone, a wait leaves the
 * start alone, and only `stop_waiting` ends a wait ("Board view: setting an
 * Item waiting takes it out of In progress", issue 1893). To do clears the stage.
 */
export function afterStep(state: StatusState, step: StatusStep): StatusState {
  if (step.name === 'set_done') {
    // A Done kept by a Done: an ending is changed only by naming one.
    if (step.done) return { ...state, status: 'done', stage: null, ending: step.ending !== undefined ? step.ending : state.status === 'done' ? (state.ending ?? null) : null };
    // A step named is where it lands, started; none named is In progress where it had started, at the step the store picks, which this cannot know.
    if (step.stage !== undefined) return { ...state, status: 'in_progress', started: true, stage: step.stage, ending: null };
    return { ...state, status: state.started ? 'in_progress' : 'to_do', stage: null, ending: null };
  }
  if (step.name === 'wait_for_reply') return { ...state, waiting: true };
  if (step.name === 'stop_waiting') return { ...state, waiting: false };
  return {
    ...state,
    started: step.started,
    status: step.started ? 'in_progress' : 'to_do',
    stage: step.started ? (step.stage === undefined ? (state.started ? (state.stage ?? null) : null) : step.stage) : null,
  };
}

/**
 * The commands that take an Item from one status to another, the row's own:
 * *In progress* keeps a start time the Item still carries and starts now where
 * it has none, *To do* clears it, neither touches a wait, and a finished Item
 * is reopened first because `set_started` and `wait_for_reply` refuse one.
 * Nothing for the status it already has.
 *
 * **A stage is a way of being In progress** ("Board view: an Item's step in a
 * process can't be recorded", issue 1895): `stage` names one, null is plain In
 * progress, which clears it, and absent leaves whichever stage it has alone.
 * **On a finished Item a stage named rides on the reopen**, one command that
 * lands it there, so no other tab draws it at the list's first step on the way;
 * plain In progress is a reopen naming none, which the store lands at the first
 * live step ("Item status: a closed Item keeps the stage it left from…", issue 2136).
 */
export function statusSteps(from: StatusState, to: ItemStatus, stage?: string | null): StatusStep[] {
  const isAt = (state: StatusState) =>
    state.status === to && (to !== 'in_progress' || stage === undefined || (state.stage ?? null) === stage);
  if (isAt(from)) return [];
  const reopen: StatusStep[] =
    from.status === 'done'
      ? [{ name: 'set_done', done: false, ...(to === 'in_progress' && typeof stage === 'string' && { stage }) }]
      : [];
  const reopened = reopen.reduce(afterStep, from);
  if (to === 'done') return [{ name: 'set_done', done: true }];
  if (isAt(reopened)) return reopen;
  return [
    ...reopen,
    { name: 'set_started', started: to === 'in_progress', ...(to === 'in_progress' && stage !== undefined && { stage }) },
  ];
}

/**
 * *Stop waiting*: the wait ended and the status untouched, the Item due `replyDays` after today where given ("Waiting for
 * reply: ending a wait… leaves the wrong due date", issue 1952); nothing for an Item not waiting. A finished Item has
 * nothing to stop, its wait being out of sight.
 */
export function stopWaitingSteps(from: StatusState, replyDays?: number): StatusStep[] {
  if (!from.waiting || from.status === 'done') return [];
  return [replyDays === undefined ? { name: 'stop_waiting' } : { name: 'stop_waiting', replyDays }];
}

/** *Wait for reply…* or *Wait again…*: a finished Item reopened first, then one wait of `days`. */
export function waitSteps(from: StatusState, days: number): StatusStep[] {
  const reopen: StatusStep[] = from.status === 'done' ? [{ name: 'set_done', done: false }] : [];
  return [...reopen, { name: 'wait_for_reply', days }];
}

/**
 * What a Status control picks: one of the statuses, or a stage's id, which is
 * In progress at that stage ("Board view: an Item's step in a process can't be
 * recorded", issue 1895). One value, so a choice is compared, held and put
 * back as the statuses alone always were.
 */
export type StatusPick = ItemStatus | (string & {});

/** Whether a pick is a status rather than a stage. */
export function isStatus(pick: StatusPick): pick is ItemStatus {
  return (ITEM_STATUSES as readonly string[]).includes(pick);
}

/** The pick an Item stands at: its stage where it is In progress at one, its status otherwise. */
export function pickOf(state: StatusState): StatusPick {
  if (state.status === 'done' && state.ending) return endingPick(state.ending);
  return state.status === 'in_progress' && state.stage ? state.stage : state.status;
}

/**
 * An ending as a Status control picks it, under Done: *Done › Rejected* ("Endings: closing an Item records nothing about how it ended", issue 1956). Prefixed, since an ending's id is told from a stage's by nothing else.
 */
const ENDING_PICK = 'ending:';
export const endingPick = (endingId: string): StatusPick => `${ENDING_PICK}${endingId}`;
/** The ending a pick names, or null for a status or a stage. */
export function endingOfPick(pick: StatusPick): string | null {
  return pick.startsWith(ENDING_PICK) ? pick.slice(ENDING_PICK.length) : null;
}

/** The commands a pick takes: plain In progress clears a stage, a stage is In progress at it, an ending is Done with it, and plain Done on an Item closed with an ending takes the ending off, keeping the finish. */
export function pickSteps(from: StatusState, pick: StatusPick): StatusStep[] {
  // An ending is Done with it: closed with it from an open Item, and only the ending changed on a finished one.
  const ending = endingOfPick(pick);
  if (ending !== null) return from.status === 'done' && (from.ending ?? null) === ending ? [] : [{ name: 'set_done', done: true, ending }];
  if (!isStatus(pick)) return statusSteps(from, 'in_progress', pick);
  // Plain Done on an Item closed with an ending takes the ending off and keeps when it finished.
  if (pick === 'done' && from.status === 'done' && from.ending) return [{ name: 'set_done', done: true, ending: null }];
  return statusSteps(from, pick, pick === 'in_progress' ? null : undefined);
}
