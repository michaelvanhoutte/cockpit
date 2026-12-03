import { describe, expect, it } from 'vitest';
import {
  afterStep,
  endingOfPick,
  endingPick,
  pickOf,
  pickSteps,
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

  /**
   * "Board view: an Item's step in a process can't be recorded" (issue 1895):
   * a stage is a way of being In progress, picked as one choice among the
   * statuses, and what is sent is what lands it there.
   */
  describe('choosing a stage sends a start at that stage, and plain In progress one at none', () => {
    const INTERVIEW = 'stage-interview';
    const OFFER = 'stage-offer';
    const at = (stage: string | null, status: ItemStatus = 'in_progress'): StatusState => ({ status, started: true, waiting: false, stage });
    const sent = (step: StatusStep) =>
      step.name === 'set_started' && step.started
        ? `start at ${step.stage ?? 'no stage'}`
        : step.name === 'set_done' && !step.done && step.stage !== undefined
          ? `reopen at ${step.stage}`
          : said(step);

    it.each([
      { situation: 'a stage on a To do Item', from: unstarted('to_do'), pick: INTERVIEW, sends: [`start at ${INTERVIEW}`] },
      { situation: 'another stage on an Item in a stage', from: at(INTERVIEW), pick: OFFER, sends: [`start at ${OFFER}`] },
      { situation: 'the stage it is in', from: at(INTERVIEW), pick: INTERVIEW, sends: [] },
      { situation: 'plain In progress on an Item in a stage', from: at(INTERVIEW), pick: 'in_progress', sends: ['start at no stage'] },
      { situation: 'plain In progress on one in none', from: at(null), pick: 'in_progress', sends: [] },
      { situation: 'To do on an Item in a stage', from: at(INTERVIEW), pick: 'to_do', sends: ['back to To do'] },
      { situation: 'Done on an Item in a stage', from: at(INTERVIEW), pick: 'done', sends: ['finish'] },
      { situation: 'a stage on a closed Item, which keeps none, is one reopen carrying it', from: at(null, 'done'), pick: INTERVIEW, sends: [`reopen at ${INTERVIEW}`] },
      { situation: 'a stage on a row closed before closing cleared it', from: at(INTERVIEW, 'done'), pick: OFFER, sends: [`reopen at ${OFFER}`] },
      { situation: 'a stage on a closed Item never started, still one reopen', from: { ...at(null, 'done'), started: false }, pick: INTERVIEW, sends: [`reopen at ${INTERVIEW}`] },
      { situation: 'plain In progress on a closed Item that had started is one reopen naming none', from: at(null, 'done'), pick: 'in_progress', sends: ['reopen'] },
      { situation: 'a stage on a closed waiting Item', from: { ...at(null, 'done'), waiting: true }, pick: INTERVIEW, sends: [`reopen at ${INTERVIEW}`] },
      { situation: 'a stage on a waiting Item', from: waiting(), pick: INTERVIEW, sends: [`start at ${INTERVIEW}`] },
    ] as const)('$situation', ({ from, pick, sends }) => {
      const steps = pickSteps(from, pick);
      expect(steps.map(sent)).toEqual(sends);
      // And lands where it was picked, the wait it had kept: the pick it then stands at is the one chosen.
      const after = steps.reduce(afterStep, from);
      expect({ pick: pickOf(after), waiting: after.waiting }).toEqual({ pick, waiting: from.waiting });
    });

    it('a start naming no stage keeps the one it has, and To do clears it', () => {
      expect(afterStep(at(INTERVIEW), { name: 'set_started', started: true }).stage).toBe(INTERVIEW);
      expect(afterStep(at(INTERVIEW), { name: 'set_started', started: false }).stage).toBeNull();
    });
  });
});

describe('Triage', () => {
  describe('choosing Done › an ending closes with it, and changes only the ending on a finished Item', () => {
    const closed = (ending: string | null): StatusState => ({ status: 'done', started: true, waiting: false, stage: 'interviewing', ending });

    it.each([
      { situation: 'from To do', from: unstarted('to_do'), sends: [{ name: 'set_done', done: true, ending: 'rejected' }] },
      { situation: 'from In progress at a stage', from: started('in_progress'), sends: [{ name: 'set_done', done: true, ending: 'rejected' }] },
      { situation: 'from Done with no ending', from: closed(null), sends: [{ name: 'set_done', done: true, ending: 'rejected' }] },
      { situation: 'from Done with another ending', from: closed('withdrew'), sends: [{ name: 'set_done', done: true, ending: 'rejected' }] },
      { situation: 'from Done with that ending', from: closed('rejected'), sends: [] },
    ])('$situation', ({ from, sends }) => {
      expect(pickSteps(from, endingPick('rejected'))).toEqual(sends);
    });

    it('is read back as the ending it names, and as nothing for a status or a stage', () => {
      expect(endingOfPick(endingPick('rejected'))).toBe('rejected');
      expect(endingOfPick('done')).toBeNull();
      expect(endingOfPick('some-stage-id')).toBeNull();
    });

    it('a closed Item stands at its ending, and reopening clears it', () => {
      const after = afterStep(unstarted('to_do'), { name: 'set_done', done: true, ending: 'rejected' });
      expect(pickOf(after)).toBe(endingPick('rejected'));
      expect(pickOf(afterStep(after, { name: 'set_done', done: false }))).toBe('to_do');
    });

    it('plain Done picked on an Item closed with an ending takes the ending off, keeping the finish', () => {
      const steps = pickSteps(closed('rejected'), 'done');
      expect(steps).toEqual([{ name: 'set_done', done: true, ending: null }]);
      expect(steps.reduce(afterStep, closed('rejected'))).toMatchObject({ status: 'done', ending: null });
      expect(pickSteps(closed(null), 'done')).toEqual([]);
    });

    it('plain Done on a closed Item keeps its ending, and plain Done on an open one has none', () => {
      expect(afterStep(closed('rejected'), { name: 'set_done', done: true }).ending).toBe('rejected');
      expect(afterStep(started('in_progress'), { name: 'set_done', done: true }).ending).toBeNull();
    });
  });
});
