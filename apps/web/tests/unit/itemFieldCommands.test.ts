import { describe, expect, it } from 'vitest';
import type { ItemStatus, StatusState } from '@cockpit/shared';
import { fieldWrites, repeatWrite } from '../../src/itemFieldCommands';

const unstarted = (status: ItemStatus): StatusState => ({ status, started: false, waiting: false });
const waiting = (status: ItemStatus = 'to_do', hasStarted = false): StatusState => ({ status, started: hasStarted, waiting: true });

describe('Item editing', () => {
  describe('a schedule is written with its due date only where the store would take the pair', () => {
    it.each([
      { situation: 'a pair on its schedule', anchorOn: '2026-12-31', dueDate: '2027-03-31', writes: { frequency: 'quarterly', schedule: { anchorOn: '2026-12-31', dueDate: '2027-03-31' } } },
      { situation: 'a pair whose due date is off its schedule (a wait for a reply moved it)', anchorOn: '2026-12-17', dueDate: '2026-12-11', writes: { frequency: 'quarterly' } },
      { situation: 'a schedule with no due date', anchorOn: '2026-12-31', dueDate: null, writes: { frequency: 'quarterly' } },
      { situation: 'a schedule whose day is left to the store', anchorOn: null, dueDate: '2026-12-31', writes: { frequency: 'quarterly' } },
    ])('$situation', ({ anchorOn, dueDate, writes }) => {
      expect(repeatWrite({ repeat: { frequency: 'quarterly', anchorOn }, dueDate })).toEqual(writes);
    });
  });
});

describe('Triage', () => {
  describe('undoing a wait puts back the due date and ends the wait, leaving the status and its run alone', () => {
    const envelope = () => ({ commandId: 'c', issuedAt: '2026-10-23T10:00:00.000Z', workspaceId: 'ws', itemId: 'i' });
    const sent = (back: Parameters<typeof fieldWrites>[2], from: StatusState) =>
      fieldWrites('wait', envelope, back, from).map(({ command }) => {
        if (command.name === 'set_due_date') return `due ${command.payload.dueDate ?? 'none'}`;
        if (command.name === 'set_started') return command.payload.started ? 'a start' : 'a back to To do';
        // Without a reply delay, so the due date put back first stays ("Waiting for reply: ending a wait… leaves the wrong due date", issue 1952).
        if (command.name === 'stop_waiting') return command.payload.replyDays === undefined ? 'stop waiting' : 'stop waiting, due anew';
        if (command.name === 'set_done') return command.payload.done ? 'finish' : 'reopen';
        return command.name;
      });

    it.each([
      {
        situation: 'a wait set on a To do Item',
        back: { status: 'to_do', started: false, waiting: false, dueDate: null },
        sends: ['due none', 'stop waiting'],
      },
      {
        situation: 'a wait set on an In progress Item',
        back: { status: 'in_progress', started: true, waiting: false, dueDate: '2026-11-02' },
        sends: ['due 2026-11-02', 'stop waiting'],
      },
      {
        situation: 'a wait set on an Item due 30 Nov, its date put back and not a reply’s',
        back: { status: 'to_do', started: false, waiting: false, dueDate: '2026-11-30' },
        sends: ['due 2026-11-30', 'stop waiting'],
      },
      {
        situation: 'a wait set again on a waiting Item',
        back: { status: 'to_do', started: false, waiting: true, dueDate: '2026-10-20' },
        sends: ['due 2026-10-20'],
      },
      {
        situation: 'a wait set on a Done Item that never waited',
        back: { status: 'done', started: false, waiting: false, dueDate: null },
        sends: ['due none', 'stop waiting', 'finish'],
      },
      {
        situation: 'a wait set on a Done Item that was waiting',
        back: { status: 'done', started: false, waiting: true, dueDate: '2026-10-20' },
        sends: ['due 2026-10-20', 'finish'],
      },
    ] as const)('$situation', ({ back, sends }) => {
      expect(sent(back, waiting())).toEqual(sends);
    });

    it('finishes again with the ending a wait on a closed Item reopened it from', () => {
      const back = { status: 'done', started: false, waiting: false, dueDate: null, ending: 'rejected' } as const;
      const finish = fieldWrites('wait', envelope, back, waiting()).flatMap(({ command }) =>
        command.name === 'set_done' && command.payload.done ? [command.payload.endingId ?? null] : [],
      );
      expect(finish).toEqual(['rejected']);
    });

    it('sends the wait itself with the days and the device’s time zone', () => {
      const [write] = fieldWrites('wait', envelope, 7, unstarted('to_do'), 'Europe/Brussels');
      expect(write?.command).toMatchObject({ name: 'wait_for_reply', payload: { days: 7, timeZone: 'Europe/Brussels' } });
      expect(write?.held).toEqual(waiting('to_do', false));
    });
  });

  describe('a step picked on a closed Item is one reopen that names it', () => {
    const envelope = () => ({ commandId: 'c', issuedAt: '2026-10-23T10:00:00.000Z', workspaceId: 'ws', itemId: 'i' });
    const closed: StatusState = { status: 'done', started: true, waiting: false, stage: null, ending: 'rejected' };

    it('sends set_done false with the stage, and holds the Item at it', () => {
      const writes = fieldWrites('status', envelope, 'stage-interview', closed);

      expect(writes.map(({ command }) => command)).toEqual([{ name: 'set_done', payload: { ...envelope(), done: false, stageId: 'stage-interview' } }]);
      expect(writes[0]?.held).toMatchObject({ status: 'in_progress', stage: 'stage-interview', ending: null });
    });

    it('sends plain In progress as a reopen naming none, which the store lands at the first step', () => {
      const writes = fieldWrites('status', envelope, 'in_progress', closed);

      expect(writes.map(({ command }) => command)).toEqual([{ name: 'set_done', payload: { ...envelope(), done: false } }]);
    });
  });

  describe('Stop waiting sends the one change and nothing else', () => {
    const envelope = () => ({ commandId: 'c', issuedAt: '2026-10-23T10:00:00.000Z', workspaceId: 'ws', itemId: 'i' });

    it('ends the wait on a waiting In progress Item, leaving where it stands as it was', () => {
      const writes = fieldWrites('wait', envelope, null, waiting('in_progress', true));

      expect(writes.map(({ command }) => command.name)).toEqual(['stop_waiting']);
      expect(writes[0]?.held).toEqual({ status: 'in_progress', started: true, waiting: false });
    });

    it('sends nothing for an Item that is not waiting', () => {
      expect(fieldWrites('wait', envelope, null, unstarted('to_do'))).toEqual([]);
    });
  });
});
