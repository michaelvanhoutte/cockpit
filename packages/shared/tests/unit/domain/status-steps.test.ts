import { describe, expect, it } from 'vitest';
import {
  afterStep,
  statusSteps,
  stopWaitingSteps,
  waitSteps,
  type ItemStatus,
  type StatusState,
  type StatusStep,
} from '../../../src/index.js';

const started = (status: ItemStatus): StatusState => ({ status, started: true, waiting: false });
const unstarted = (status: ItemStatus): StatusState => ({ status, started: false, waiting: false });
const waiting = (status: ItemStatus = 'to_do', hasStarted = false): StatusState => ({ status, started: hasStarted, waiting: true });

/** What each step asks for, in the words a reader of the table would use. */
const said = (step: StatusStep) => {
  if (step.name === 'set_started') return step.started ? 'start' : 'back to To do';
  if (step.name === 'wait_for_reply') return `wait ${step.days}`;
  if (step.name === 'stop_waiting') return 'stop waiting';
  return step.done ? 'finish' : 'reopen';
};

describe('Triage', () => {
  describe('choosing a status sends what the row would send', () => {
    it.each([
      { situation: 'To do to In progress', from: unstarted('to_do'), to: 'in_progress', sends: ['start'] },
      { situation: 'In progress to To do', from: started('in_progress'), to: 'to_do', sends: ['back to To do'] },
      { situation: 'In progress to Done', from: started('in_progress'), to: 'done', sends: ['finish'] },
      { situation: 'Done, start kept, to In progress', from: started('done'), to: 'in_progress', sends: ['reopen'] },
      {
        situation: 'Done, no start, to In progress',
        from: unstarted('done'),
        to: 'in_progress',
        sends: ['reopen', 'start'],
      },
      {
        situation: 'Done, start kept, to To do',
        from: started('done'),
        to: 'to_do',
        sends: ['reopen', 'back to To do'],
      },
      { situation: 'Done, no start, to To do', from: unstarted('done'), to: 'to_do', sends: ['reopen'] },
      { situation: 'To do to Done', from: unstarted('to_do'), to: 'done', sends: ['finish'] },
      { situation: 'To do to To do', from: unstarted('to_do'), to: 'to_do', sends: [] },
      { situation: 'In progress to In progress', from: started('in_progress'), to: 'in_progress', sends: [] },
      { situation: 'Done to Done', from: started('done'), to: 'done', sends: [] },
      { situation: 'a waiting To do Item to In progress, the wait left alone', from: waiting(), to: 'in_progress', sends: ['start'] },
      { situation: 'a waiting Item started before, to In progress', from: waiting('to_do', true), to: 'in_progress', sends: ['start'] },
      { situation: 'a waiting In progress Item to To do, the wait left alone', from: waiting('in_progress', true), to: 'to_do', sends: ['back to To do'] },
      { situation: 'a waiting Item to Done, the wait kept', from: waiting(), to: 'done', sends: ['finish'] },
      { situation: 'Done from waiting, to In progress', from: waiting('done', true), to: 'in_progress', sends: ['reopen'] },
      { situation: 'Done from waiting, to To do', from: waiting('done', true), to: 'to_do', sends: ['reopen', 'back to To do'] },
    ] as const)('$situation', ({ from, to, sends }) => {
      expect(statusSteps(from, to).map(said)).toEqual(sends);
    });
  });

  describe('waiting for a reply reopens a finished Item first, and waits again on a waiting one', () => {
    it.each([
      { situation: 'To do', from: unstarted('to_do'), days: 3, sends: ['wait 3'] },
      { situation: 'In progress', from: started('in_progress'), days: 1, sends: ['wait 1'] },
      { situation: 'already waiting', from: waiting(), days: 7, sends: ['wait 7'] },
      { situation: 'Done', from: unstarted('done'), days: 14, sends: ['reopen', 'wait 14'] },
    ] as const)('$situation', ({ from, days, sends }) => {
      expect(waitSteps(from, days).map(said)).toEqual(sends);
    });
  });

  describe('stopping a wait ends only the wait', () => {
    it.each([
      { situation: 'a waiting To do Item', from: waiting(), sends: ['stop waiting'] },
      { situation: 'a waiting In progress Item', from: waiting('in_progress', true), sends: ['stop waiting'] },
      { situation: 'an Item not waiting', from: unstarted('to_do'), sends: [] },
      { situation: 'a finished Item whose wait Done kept', from: waiting('done', true), sends: [] },
    ] as const)('$situation', ({ from, sends }) => {
      expect(stopWaitingSteps(from).map(said)).toEqual(sends);
    });
  });

  describe('what each step leaves an Item as: the status and the wait move apart', () => {
    it.each([
      { situation: 'In progress on a waiting Item', from: waiting(), step: { name: 'set_started', started: true }, status: 'in_progress', stillWaiting: true },
      { situation: 'To do on a waiting In progress Item', from: waiting('in_progress', true), step: { name: 'set_started', started: false }, status: 'to_do', stillWaiting: true },
      { situation: 'stopping the wait on an In progress Item', from: waiting('in_progress', true), step: { name: 'stop_waiting' }, status: 'in_progress', stillWaiting: false },
      { situation: 'waiting on an In progress Item', from: started('in_progress'), step: { name: 'wait_for_reply', days: 3 }, status: 'in_progress', stillWaiting: true },
      { situation: 'undoing Done on an Item that was waiting', from: waiting('done', true), step: { name: 'set_done', done: false }, status: 'in_progress', stillWaiting: true },
    ] as const)('$situation', ({ from, step, status, stillWaiting }) => {
      const after = afterStep(from, step);
      expect({ status: after.status, waiting: after.waiting }).toEqual({ status, waiting: stillWaiting });
    });
  });
});
