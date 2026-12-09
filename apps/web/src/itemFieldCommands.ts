import {
  afterStep,
  asNextAction,
  pickOf,
  pickSteps,
  scheduleRefusal,
  stopWaitingSteps,
  waitSteps,
  type ItemStatus,
  type StatusPick,
  type Priority,
  type RepeatFrequency,
  type StatusState,
  type StatusStep,
} from '@cockpit/shared';
import type { Swatch } from '@cockpit/shared/board';
import type { CommandArgs } from './api/queries';

/** A wait for a reply asked for in the form and not yet written: how many days, and the due date that gives. */
export interface Wait {
  days: number;
  dueDate: string;
}

/**
 * The schedule the Repeats chip holds: how often, and the day it counts from where the box chose one (`null` for one the
 * Item already had that the box has not touched, or for a schedule whose day the store decides).
 */
export interface Repeat {
  frequency: RepeatFrequency;
  anchorOn: string | null;
}

/**
 * What the `repeat` field writes: how often, and where the box chose the day it counts from, that day with the due date
 * it gives, which travel in the one change ("Repeating Items: the Repeats box shows a due date you can’t set there…", issue 2287). `null` stops it.
 */
export type RepeatWrite = { frequency: RepeatFrequency; schedule?: { anchorOn: string; dueDate: string } } | null;

/** What a draft's schedule writes: the schedule alone, or with the due date it gives where the box chose its day. */
export const repeatWrite = (draft: Pick<Draft, 'repeat' | 'dueDate'>): RepeatWrite => {
  if (draft.repeat === null) return null;
  const { frequency, anchorOn } = draft.repeat;
  // Only a pair the store would take: one that is off its schedule (a wait for a reply moved the date) is sent as the frequency alone.
  const onSchedule = anchorOn !== null && draft.dueDate !== null && scheduleRefusal(frequency, anchorOn, draft.dueDate) === null;
  return { frequency, ...(onSchedule && { schedule: { anchorOn, dueDate: draft.dueDate! } }) };
};

/**
 * What the two boxes, the priority and status controls and the due date
 * hold, before anything is sent. `status` is what the Status control holds;
 * `started` and `waiting` are never picked, only what the item carries, and
 * move when a status write lands.
 */
export interface Draft extends StatusState {
  title: string;
  /** What the Next action box holds; empty for none (`asStored` sends none). */
  nextAction: string;
  description: string;
  priority: Priority | null;
  /** ISO calendar date (`2026-09-30`), or `null` for none - the empty string the date input shows for "unset" is never stored in the draft. */
  dueDate: string | null;
  /** *Wait for reply…* or *Wait again…* as chosen here, written as one change with the due date it gives; `null` where none was chosen. */
  wait: Wait | null;
  /** The category chosen in its picker, already trimmed and within the limit, or `null` for none ("Item categories", issue 1997). */
  category: string | null;
  /** The colour chosen in its chip, or `null` for none ("Item colour", issue 2152). */
  colour: Swatch | null;
  /** How often the Item repeats as its chip holds it, or `null` for not at all ("Recurring items: there is no way to make an Item repeat from the Item itself", issue 2234). */
  repeat: Repeat | null;
}

/**
 * The fields the item's form edits, in the order they are sent: a wait before the due date, so a date typed after choosing one lands over it,
 * and the schedule after the due date it counts from and before the status, so an Item finished in the same Save has its schedule when it closes.
 */
export const FIELDS = ['title', 'nextAction', 'description', 'priority', 'wait', 'dueDate', 'repeat', 'status', 'category', 'colour'] as const;
export type Field = (typeof FIELDS)[number];

/** What each field is called where a person is told it changed. */
export const FIELD_NAMES: Record<Field, string> = {
  title: 'title',
  nextAction: 'next action',
  description: 'description',
  priority: 'priority',
  wait: 'wait for a reply',
  dueDate: 'due date',
  status: 'status',
  category: 'category',
  colour: 'colour',
  repeat: 'repeat',
};

/** Where a wait goes back to when it is undone: the status and due date it replaced. */
export interface WaitPutBack {
  status: ItemStatus;
  started: boolean;
  waiting: boolean;
  dueDate: string | null;
  /** How it ended, which a wait's reopening cleared ("Endings: closing an Item records nothing about how it ended", issue 1956); absent reads as none. */
  ending?: string | null;
}

/** What the wait field writes: a wait of so many days, or the state a wait is undone back to. */
export type WaitValue = number | WaitPutBack;

/**
 * What a field is stored as: the text trimmed, an empty description as none -
 * the same reading `whatChanged` compares on, so a value sent and a value
 * compared can never differ.
 */
export function asStored(draft: Draft, field: Field): string | Priority | StatusPick | number | RepeatWrite {
  if (field === 'title') return draft.title.trim();
  if (field === 'description') return draft.description.trim() || null;
  if (field === 'nextAction') return asNextAction(draft.nextAction);
  // The status as picked: a stage's id where it is In progress at one ("Board view: an Item's step in a process can't be recorded", issue 1895).
  if (field === 'status') return pickOf(draft);
  if (field === 'wait') return draft.wait?.days ?? null;
  if (field === 'repeat') return repeatWrite(draft);
  return draft[field] as string | Priority | null;
}

/**
 * A wait undone, from where it left the Item (`from`) to what it replaced
 * (`back`): the wait ended where there was none before - the start and the
 * status untouched, as a wait never changed them - then finished with again
 * where it was Done. The due date goes back separately.
 */
export function waitUndoneSteps(from: StatusState, back: WaitPutBack): StatusStep[] {
  const ended: StatusStep[] = back.waiting || !from.waiting ? [] : [{ name: 'stop_waiting' }];
  return back.status === 'done'
    ? [...ended, { name: 'set_done', done: true, ...(back.ending && { ending: back.ending }) }]
    : ended;
}

type Envelope = {
  commandId: string;
  issuedAt: string;
  workspaceId: string;
  itemId: string;
};

/** One change, and what the Item holds once it has landed - `null` for a field that is not the status, which is simply its value. */
export interface FieldWrite {
  command: CommandArgs;
  held: StatusState | null;
}

/**
 * The changes that set one field to a value, in the order they are sent: what
 * the batched Save and the docked form's per-field commits both send, and what
 * an undo sends back. Every field is one change but the status and a wait, which
 * can be two or three, so each takes its own envelope. `timeZone` is the
 * device's, which a wait counts its days on.
 */
export function fieldWrites(
  field: Field,
  envelope: () => Envelope,
  value: string | Priority | StatusPick | WaitValue | RepeatWrite,
  from: StatusState,
  timeZone = 'UTC',
): FieldWrite[] {
  const one = (command: (e: Envelope) => CommandArgs): FieldWrite[] => [
    { command: command(envelope()), held: null },
  ];
  /** Where the Item stands, and nothing else a caller's draft carries beside it. */
  const standing: StatusState = {
    status: from.status,
    started: from.started,
    waiting: from.waiting,
    ...(from.stage !== undefined && { stage: from.stage }),
  };
  /** The steps as changes, each holding where the Item stands once it has landed. */
  const stepped = (steps: StatusStep[]): FieldWrite[] => {
    let state = standing;
    return steps.map((step) => {
      state = afterStep(state, step);
      const e = envelope();
      const command: CommandArgs =
        step.name === 'set_done'
          ? { name: 'set_done', payload: { ...e, done: step.done, ...(step.ending !== undefined && { endingId: step.ending }), ...(step.stage !== undefined && { stageId: step.stage }) } }
          : step.name === 'set_started'
            ? {
                name: 'set_started',
                payload: { ...e, started: step.started, ...(step.stage !== undefined && { stageId: step.stage }) },
              }
            : step.name === 'stop_waiting'
              ? { name: 'stop_waiting', payload: step.replyDays === undefined ? e : { ...e, replyDays: step.replyDays, timeZone } }
              : { name: 'wait_for_reply', payload: { ...e, days: step.days, timeZone } };
      return { command, held: state };
    });
  };
  switch (field) {
    case 'title':
      return one((e) => ({ name: 'set_title', payload: { ...e, title: value as string } }));
    case 'nextAction':
      return one((e) => ({ name: 'set_next_action', payload: { ...e, nextAction: (value as string | null) ?? '' } }));
    case 'description':
      return one((e) => ({
        name: 'set_description',
        payload: { ...e, description: value as string | null },
      }));
    case 'priority':
      return one((e) => ({ name: 'set_priority', payload: { ...e, priority: value as Priority | null } }));
    case 'dueDate':
      return one((e) => ({ name: 'set_due_date', payload: { ...e, dueDate: value as string | null } }));
    case 'category':
      return one((e) => ({ name: 'set_item_category', payload: { ...e, category: value as string | null } }));
    case 'colour':
      return one((e) => ({ name: 'set_item_colour', payload: { ...e, colour: value as Swatch | null } }));
    case 'repeat':
      return one((e) => ({
        name: 'set_repeat',
        payload: {
          ...e,
          repeat:
            value === null
              ? null
              : {
                  frequency: (value as NonNullable<RepeatWrite>).frequency,
                  timeZone,
                  ...((value as NonNullable<RepeatWrite>).schedule ?? {}),
                },
        },
      }));
    case 'status':
      return stepped(pickSteps(from, value as StatusPick));
    case 'wait': {
      if (typeof value === 'number') return stepped(waitSteps(from, value));
      // No value: the wait ended and nothing else touched (issue 1893), the due date included, as no reply delay is sent.
      if (value === null) return stepped(stopWaitingSteps(standing));
      const back = value as WaitPutBack;
      // The due date first, while the Item is still open to take it the way it was.
      const dueDate = one((e) => ({ name: 'set_due_date', payload: { ...e, dueDate: back.dueDate } }));
      return [...dueDate.map((write) => ({ ...write, held: standing })), ...stepped(waitUndoneSteps(standing, back))];
    }
  }
}
