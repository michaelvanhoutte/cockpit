import { describe, expect, it } from 'vitest';
import { isWaiting, itemStatus, type Item } from '@cockpit/shared';
import {
  applyConversationTurn,
  applyDropDraft,
  applyEndWaitForReplace,
  applyStartDraft,
  decideDropDraft,
  madeChildTitledBy,
  statusBeforeDraftIn,
  statusBeforeDraftOf,
  statusBeforeDraftReplacing,
  turnCountsAs,
  turnDueDate,
} from '../../../src/domain/conversations.js';
import { captureItem } from '../../../src/domain/items.js';

/**
 * L1: what a message in a followed conversation does to the Item following it
 * ("A Gmail starred conversation is one Item whose status follows who wrote
 * last", issue 1705) - a pure decision over the Item and the turn. That the
 * store applies it with the conversation's row in one logged change is
 * conversations-on-the-host.test.ts's, at L2.
 */

const MADE = '2026-10-05T08:00:00.000Z';
/** When the turn is recorded: a Wednesday, 14:00 in Brussels. */
const RECORDED = '2026-10-07T12:00:00.000Z';
const BRUSSELS = ['Europe/Brussels'];

function anItem(overrides: Partial<Item> = {}): Item {
  return {
    ...captureItem(
      {
        commandId: '018f0000-0000-7000-8000-000000000001',
        workspaceId: 'ws-home',
        issuedAt: MADE,
        itemId: '018f0000-0000-7000-8000-000000000002',
        message: 'Plan a dinner with Steven Noels',
      },
      'tenant-default',
    ),
    ...overrides,
  };
}

const WAITING = { waitingSince: '2026-10-05T09:00:00.000Z', updatedAt: '2026-10-05T09:00:00.000Z' };
/** A wait of 3 days and a reply due the same day, so the cases about who wrote read their due dates off the day itself. */
const SAME_DAY = { followUpDays: 3, replyDays: 0 };

describe('Triage', () => {
  describe('who wrote last in a followed conversation sets the wait and replaces its due date, never the status', () => {
    const STARTED = { startedAt: '2026-10-05T09:00:00.000Z', updatedAt: '2026-10-05T09:00:00.000Z' };
    it.each([
      {
        situation: 'their reply on a waiting In progress Item',
        item: anItem({ ...WAITING, ...STARTED }),
        by: 'them' as const,
        status: 'in_progress',
        due: '2026-10-07',
        waitingSince: null,
        startedAt: STARTED.startedAt,
      },
      {
        situation: 'their reply on a waiting To do Item',
        item: anItem(WAITING),
        by: 'them' as const,
        status: 'to_do',
        due: '2026-10-07',
        waitingSince: null,
        startedAt: null,
      },
      {
        situation: 'their message on an Item in progress that was not waiting',
        item: anItem(STARTED),
        by: 'them' as const,
        status: 'in_progress',
        due: '2026-10-07',
        waitingSince: null,
        startedAt: STARTED.startedAt,
      },
      {
        situation: 'your message on an Item to do',
        item: anItem(),
        by: 'you' as const,
        status: 'to_do',
        due: '2026-10-10',
        waitingSince: RECORDED,
        startedAt: null,
      },
      {
        situation: 'your message on an Item in progress, which keeps its start',
        item: anItem(STARTED),
        by: 'you' as const,
        status: 'in_progress',
        due: '2026-10-10',
        waitingSince: RECORDED,
        startedAt: STARTED.startedAt,
      },
      {
        situation: 'your message on an Item already waiting, which keeps waiting from when it started',
        item: anItem({ ...WAITING, dueDate: '2026-10-08' }),
        by: 'you' as const,
        status: 'to_do',
        due: '2026-10-10',
        waitingSince: WAITING.waitingSince,
        startedAt: null,
      },
      {
        situation: 'a message on an Item whose due date you set',
        item: anItem({ dueDate: '2026-12-24', dueDateSetAt: '2026-10-05T09:00:00.000Z', dueDateChosenAt: '2026-10-05T09:00:00.000Z', updatedAt: '2026-10-05T09:00:00.000Z' }),
        by: 'them' as const,
        status: 'to_do',
        due: '2026-10-07',
        waitingSince: null,
        startedAt: null,
      },
    ])('$situation: $status, due $due', ({ item, by, status, due, waitingSince, startedAt }) => {
      const dueDate = turnDueDate(by, RECORDED, BRUSSELS, SAME_DAY);

      const after = applyConversationTurn(item, { by, recordedAt: RECORDED }, dueDate)!;

      expect({ status: itemStatus(after), due: after.dueDate, waitingSince: after.waitingSince, startedAt: after.startedAt }).toEqual({
        status,
        due,
        waitingSince,
        startedAt,
      });
      expect(after.dueDateSetAt).toBe(RECORDED);
    });

    // Issue 1760: your message waits only where someone else is on the conversation.
    it.each([
      { situation: 'your message on a conversation nobody else is on', by: 'you' as const, othersOnIt: false, waiting: false, due: '2026-10-07' },
      { situation: 'your message on a conversation someone else is on', by: 'you' as const, othersOnIt: true, waiting: true, due: '2026-10-10' },
      { situation: 'your message, the source not saying who else is on it', by: 'you' as const, othersOnIt: undefined, waiting: true, due: '2026-10-10' },
      { situation: 'their message on a conversation nobody else is on', by: 'them' as const, othersOnIt: false, waiting: false, due: '2026-10-07' },
    ])('$situation: waiting $waiting, due $due', ({ by, othersOnIt, waiting, due }) => {
      const counted = turnCountsAs(by, othersOnIt);
      const dueDate = turnDueDate(counted, RECORDED, BRUSSELS, SAME_DAY);

      const after = applyConversationTurn(anItem(), { by: counted, recordedAt: RECORDED }, dueDate)!;

      expect({ waiting: isWaiting(after), due: after.dueDate }).toEqual({ waiting, due });
    });

    it.each([
      { situation: 'done', item: anItem({ completedAt: '2026-10-06T09:00:00.000Z', updatedAt: '2026-10-06T09:00:00.000Z' }) },
      { situation: 'dismissed', item: anItem({ deletedAt: '2026-10-06T09:00:00.000Z', updatedAt: '2026-10-06T09:00:00.000Z' }) },
    ])('changes nothing on an Item $situation', ({ item }) => {
      for (const by of ['you', 'them'] as const) {
        expect(applyConversationTurn(item, { by, recordedAt: RECORDED }, '2026-10-10')).toBeNull();
      }
    });

    it('still applies on an Item a device running fast last changed "after" it, and keeps that Item’s last change', () => {
      const ahead = '2026-10-07T13:00:00.000Z';
      const item = anItem({ startedAt: ahead, updatedAt: ahead });

      const after = applyConversationTurn(item, { by: 'them', recordedAt: RECORDED }, '2026-10-10')!;

      expect({ status: itemStatus(after), due: after.dueDate, updatedAt: after.updatedAt }).toEqual({
        status: 'in_progress',
        due: '2026-10-10',
        updatedAt: ahead,
      });
    });

    // "Board view: an Item's step in a process can't be recorded" (issue 1895).
    it('their reply keeps the stage an Item is at, and its start, and ends the wait', () => {
      const item = anItem({ ...WAITING, startedAt: '2026-10-05T09:00:00.000Z', stageId: 'stage-interview' });

      const after = applyConversationTurn(item, { by: 'them', recordedAt: RECORDED }, '2026-10-10')!;

      expect({ stageId: after.stageId, startedAt: after.startedAt, waiting: isWaiting(after) }).toEqual({
        stageId: 'stage-interview',
        startedAt: '2026-10-05T09:00:00.000Z',
        waiting: false,
      });
    });

    it('counts the days from the day on the account’s own calendar, not the UTC one', () => {
      // 23:30 in Brussels on the 7th is already the 8th there.
      expect(turnDueDate('you', '2026-10-07T22:30:00.000Z', BRUSSELS, SAME_DAY)).toBe('2026-10-11');
      expect(turnDueDate('you', '2026-10-07T22:30:00.000Z', [], SAME_DAY)).toBe('2026-10-10');
    });
  });

  // "Waiting for reply: ending a wait, or their reply in a followed conversation, leaves the wrong due date" (issue 1952).
  describe('their reply in a followed conversation makes the Item due today plus the reply delay; yours still waits the Follow-ups delay', () => {
    it.each([
      { situation: 'their reply, delay 1', by: 'them' as const, replyDays: 1, due: '2026-10-08' },
      { situation: 'their reply, delay 0', by: 'them' as const, replyDays: 0, due: '2026-10-07' },
      { situation: 'your message, the wait’s 3 days whatever the reply delay', by: 'you' as const, replyDays: 1, due: '2026-10-10' },
    ])('$situation: due $due', ({ by, replyDays, due }) => {
      const dueDate = turnDueDate(by, RECORDED, BRUSSELS, { followUpDays: 3, replyDays });

      expect(applyConversationTurn(anItem(WAITING), { by, recordedAt: RECORDED }, dueDate)!.dueDate).toBe(due);
    });
  });

  describe('Email… puts an Item In progress, and a draft never made or deleted unsent puts back the status it had', () => {
    const CLICKED = '2026-10-07T12:00:00.000Z';
    const PUT_BACK = '2026-10-07T12:05:00.000Z';
    const STARTED = { startedAt: '2026-10-05T09:00:00.000Z', updatedAt: '2026-10-05T09:00:00.000Z' };

    it.each([
      { situation: 'to do', item: anItem(), back: 'to_do' },
      { situation: 'in progress', item: anItem(STARTED), back: 'in_progress' },
      { situation: 'waiting for a reply, still waiting while drafting', item: anItem(WAITING), back: 'to_do' },
    ])('an Item $situation goes In progress, and comes back $back', ({ item, back }) => {
      const before = statusBeforeDraftIn(statusBeforeDraftOf(item, true))!;

      const drafting = applyStartDraft(item, CLICKED);
      const after = applyDropDraft(drafting, before, PUT_BACK)!;

      expect(itemStatus(drafting)).toBe('in_progress');
      expect(itemStatus(after)).toBe(back);
      expect({ startedAt: after.startedAt, waitingSince: after.waitingSince }).toEqual({
        startedAt: item.startedAt,
        waitingSince: item.waitingSince,
      });
    });

    it('a draft dropped from an Item that was To do leaves a stage chosen while drafting, the person’s later word (issue 1895)', () => {
      const item = anItem();
      const before = statusBeforeDraftIn(statusBeforeDraftOf(item, true))!;
      const drafting = { ...applyStartDraft(item, CLICKED), stageId: 'stage-interview' };

      expect(applyDropDraft(drafting, before, PUT_BACK)).toBeNull();
    });

    it('keeps the start of an Item already In progress', () => {
      expect(applyStartDraft(anItem(STARTED), CLICKED).startedAt).toBe(STARTED.startedAt);
    });

    it.each([
      { situation: 'set To do by hand meanwhile', change: { startedAt: null } },
      { situation: 'taken off waiting meanwhile', change: { waitingSince: null } },
      { situation: 'waited on again meanwhile, a new wait', change: { waitingSince: PUT_BACK } },
      { situation: 'done meanwhile', change: { completedAt: PUT_BACK } },
      { situation: 'dismissed meanwhile', change: { deletedAt: PUT_BACK } },
    ])('puts nothing back on an Item $situation', ({ change }) => {
      const item = anItem(WAITING);
      const drafting = { ...applyStartDraft(item, CLICKED), ...change };

      expect(applyDropDraft(drafting, statusBeforeDraftIn(statusBeforeDraftOf(item, true))!, PUT_BACK)).toBeNull();
    });

    describe('Write… on an Item that follows an email (issue 2072): the wait the email had ends, and a draft deleted unsent puts it back', () => {
      const FOLLOWED = { connectorId: 'gmail', externalAccountKey: 'anna@example.com', conversationId: 'thread-1', stoppedAt: null, lastAt: MADE };

      it('puts back the wait it ended, though the Item no longer waits when the draft is dropped', () => {
        const item = anItem(WAITING);
        const before = statusBeforeDraftIn(statusBeforeDraftOf(item, true, undefined, FOLLOWED))!;

        const drafting = applyEndWaitForReplace(applyStartDraft(item, CLICKED));
        const after = applyDropDraft(drafting, before, PUT_BACK)!;

        expect(isWaiting(drafting)).toBe(false);
        expect(before).toMatchObject({ waitEnded: true, replaces: FOLLOWED });
        expect(after.waitingSince).toBe(item.waitingSince);
      });

      it('puts nothing back where it was waited on again meanwhile, a new wait', () => {
        const item = anItem(WAITING);
        const before = statusBeforeDraftIn(statusBeforeDraftOf(item, true, undefined, FOLLOWED))!;
        const drafting = { ...applyEndWaitForReplace(applyStartDraft(item, CLICKED)), waitingSince: PUT_BACK };

        expect(applyDropDraft(drafting, before, PUT_BACK)).toBeNull();
      });

      it('has no wait to end or put back on an Item that was not waiting, and names the follow it replaces', () => {
        const item = anItem(STARTED);
        const before = statusBeforeDraftIn(statusBeforeDraftOf(item, true, undefined, { ...FOLLOWED, stoppedAt: MADE }))!;

        expect(before).toMatchObject({ waitEnded: false, replaces: { conversationId: 'thread-1', stoppedAt: MADE } });
        expect(statusBeforeDraftIn(statusBeforeDraftOf(item, true))).toMatchObject({ waitEnded: false, replaces: null });
      });

      it('adds the follow it replaces to a record a click before already kept', () => {
        const item = anItem(WAITING);
        const kept = statusBeforeDraftReplacing(statusBeforeDraftOf(item, true), item, FOLLOWED);

        expect(statusBeforeDraftIn(kept)).toMatchObject({ opened: true, waitingSince: item.waitingSince, waitEnded: true, replaces: FOLLOWED });
      });
    });

    it('says whether the draft started its conversation, and reads nothing it did not write', () => {
      expect(statusBeforeDraftIn(statusBeforeDraftOf(anItem(), true))?.opened).toBe(true);
      expect(statusBeforeDraftIn(statusBeforeDraftOf(anItem(), false))?.opened).toBe(false);
      expect(statusBeforeDraftIn(null)).toBeNull();
      expect(statusBeforeDraftIn('not json')).toBeNull();
    });
  });

  describe('Email in a new child…: a draft never made or deleted unsent takes the child made for it away, while nobody has touched it', () => {
    const CLICKED = '2026-10-07T12:00:00.000Z';
    const DROPPED = '2026-10-07T12:05:00.000Z';
    const LATER = '2026-10-07T12:02:00.000Z';
    const UNTOUCHED = { onAPanel: false, onAWhiteboard: false, holdsItems: false, hasAttachments: false };

    /** A child made at the click: the Item as it was made, the status kept for the draft, and the Item as the click left it. */
    const madeFor = (title = 'Acme') => {
      const made = anItem({ title, updatedAt: CLICKED });
      return {
        before: statusBeforeDraftIn(statusBeforeDraftOf(made, true, { title, at: CLICKED }))!,
        drafting: applyStartDraft(made, CLICKED),
      };
    };

    it('dismisses an Item made for the draft instead of putting its status back, keeps the title it was made with, and has nothing in progress when brought back', () => {
      const { before, drafting } = madeFor();

      const decided = decideDropDraft(drafting, before, DROPPED, UNTOUCHED);

      expect(before).toMatchObject({ madeForThisDraft: true, madeWithTitle: 'Acme', madeAt: CLICKED });
      expect(decided).toMatchObject({ kind: 'dismiss', item: { deletedAt: DROPPED, startedAt: null, waitingSince: null } });
    });

    it('puts the status back on an Item that was not made for the draft, as Email… always has', () => {
      const item = anItem();
      const before = statusBeforeDraftIn(statusBeforeDraftOf(item, true))!;

      const decided = decideDropDraft(applyStartDraft(item, CLICKED), before, DROPPED, UNTOUCHED);

      expect(before).toMatchObject({ madeForThisDraft: false, madeWithTitle: null, madeAt: null });
      expect(decided).toMatchObject({ kind: 'put back', item: { startedAt: null, deletedAt: null } });
    });

    it.each([
      { situation: 'renamed', change: { title: 'Acme: contract', updatedAt: LATER }, worked: UNTOUCHED },
      { situation: 'given a description', change: { description: 'Her address', updatedAt: LATER }, worked: UNTOUCHED },
      { situation: 'given a due date', change: { dueDate: '2026-10-09' }, worked: UNTOUCHED },
      { situation: 'given a priority', change: { priority: 'high' as const }, worked: UNTOUCHED },
      { situation: 'given a next action', change: { nextAction: 'Call her' }, worked: UNTOUCHED },
      { situation: 'changed in any field since the click', change: { updatedAt: LATER }, worked: UNTOUCHED },
      { situation: 'filed on a Panel', change: {}, worked: { ...UNTOUCHED, onAPanel: true } },
      { situation: 'put on a whiteboard', change: {}, worked: { ...UNTOUCHED, onAWhiteboard: true } },
      { situation: 'holding an Item', change: {}, worked: { ...UNTOUCHED, holdsItems: true } },
      { situation: 'given an attachment', change: {}, worked: { ...UNTOUCHED, hasAttachments: true } },
    ])('puts the status back on a child $situation since it was made, which stays', ({ change, worked }) => {
      const { before, drafting } = madeFor();

      const decided = decideDropDraft({ ...drafting, ...change }, before, DROPPED, worked);

      expect(decided).toMatchObject({ kind: 'put back', item: { startedAt: null, deletedAt: null } });
    });

    it('puts the status back, never dismisses, on a draft started after the child was sent (its wait ended, so what it keeps no longer says it was made for one)', () => {
      const sent = anItem({ title: 'Acme', startedAt: CLICKED });
      const before = statusBeforeDraftIn(statusBeforeDraftOf(sent, false))!;

      const decided = decideDropDraft(applyStartDraft(sent, DROPPED), before, DROPPED, UNTOUCHED);

      expect(decided?.kind).toBe('put back');
    });

    it.each([
      { situation: 'finished meanwhile', change: { completedAt: DROPPED } },
      { situation: 'dismissed meanwhile', change: { deletedAt: DROPPED } },
    ])('changes nothing on a child $situation', ({ change }) => {
      const { before, drafting } = madeFor();

      expect(decideDropDraft({ ...drafting, ...change }, before, DROPPED, UNTOUCHED)).toBeNull();
    });

    it.each([
      { situation: 'a subject differing from the title', title: 'Acme', subject: 'Re: planning gesprek', is: 'Re: planning gesprek' },
      { situation: 'a subject with spaces round it', title: 'Acme', subject: '  Re: planning  ', is: 'Re: planning' },
      { situation: 'the subject the child was made with', title: 'Acme', subject: 'Acme', is: null },
      { situation: 'an empty subject', title: 'Acme', subject: '', is: null },
      { situation: 'a subject of blanks', title: 'Acme', subject: '   ', is: null },
      { situation: 'no subject', title: 'Acme', subject: undefined, is: null },
      { situation: 'a child renamed since it was made', title: 'Acme: contract', subject: 'Re: planning gesprek', is: null },
    ])('titles the child made for the draft with the sent subject: $situation gives $is', ({ title, subject, is }) => {
      const { before, drafting } = madeFor('Acme');

      expect(madeChildTitledBy({ ...drafting, title }, before, subject)).toBe(is);
    });

    it('never titles an Item that was not made for the draft, or one with nothing kept', () => {
      const item = anItem({ title: 'Acme' });
      const emailed = statusBeforeDraftIn(statusBeforeDraftOf(item, true))!;

      expect(madeChildTitledBy(item, emailed, 'Re: planning gesprek')).toBeNull();
      expect(madeChildTitledBy(item, null, 'Re: planning gesprek')).toBeNull();
    });

    it('reads a status kept by a Worker from before it as not made for the draft', () => {
      const old = JSON.stringify({ startedAt: null, waitingSince: null, opened: true });

      expect(statusBeforeDraftIn(old)).toMatchObject({ madeForThisDraft: false, madeWithTitle: null, madeAt: null });
    });
  });
});
