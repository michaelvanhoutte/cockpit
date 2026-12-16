import { describe, expect, it } from 'vitest';
import type { Item } from '@cockpit/shared';
import {
  applyProposedFields,
  applyProposedPanel,
  applyPastedLinkRead,
  applyProposedTexts,
  applySetDescription,
  applySetDismissed,
  applySetDone,
  applySetDueDate,
  applySetItemColour,
  applySetNextAction,
  applySetPriority,
  applySetStarted,
  applySetTitle,
  applyStopWaiting,
  asStored,
  captureItem,
  decideWorkspace,
  dueDateIsOpen,
} from '../../../src/domain/items.js';

const MADE = '2026-08-12T10:00:00.000Z';
const LATER = '2026-08-12T10:00:01.000Z';
const LATEST = '2026-08-12T10:00:02.000Z';

const request = {
  commandId: '018f0000-0000-7000-8000-000000000001',
  workspaceId: 'ws-work',
};

function anItem(overrides: Partial<Item> = {}): Item {
  return {
    ...captureItem(
      {
        ...request,
        issuedAt: MADE,
        itemId: '018f0000-0000-7000-8000-000000000002',
        message: 'Make appointment with Novy',
      },
      'tenant-default',
    ),
    ...overrides,
  };
}

const done = (item: Item, at: string, isDone: boolean) =>
  applySetDone(item, { ...request, issuedAt: at, itemId: 'x', done: isDone });

const dismissed = (item: Item, at: string, isDismissed: boolean) =>
  applySetDismissed(item, { ...request, issuedAt: at, itemId: 'x', dismissed: isDismissed });

const started = (item: Item, at: string, isStarted: boolean) =>
  applySetStarted(item, { ...request, issuedAt: at, itemId: 'x', started: isStarted });

const stoppedWaiting = (item: Item, at: string) => applyStopWaiting(item, { ...request, issuedAt: at, itemId: 'x' });

const titled = (item: Item, at: string, title: string) =>
  applySetTitle(item, { ...request, issuedAt: at, itemId: item.id, title })!;

const described = (item: Item, at: string, description: string) =>
  applySetDescription(item, { ...request, issuedAt: at, itemId: item.id, description })!;

const nextActed = (item: Item, at: string, nextAction: string) =>
  applySetNextAction(item, { ...request, issuedAt: at, itemId: item.id, nextAction })!;

const dueDated = (item: Item, at: string, dueDate: string | null) =>
  applySetDueDate(item, { ...request, issuedAt: at, itemId: item.id, dueDate });

describe('Capture', () => {
  describe('a thought captured in the app arrives yours to deal with', () => {
    it('has no source behind it and is stamped with the time it was made', () => {
      const item = anItem();
      expect(item.source).toBe('internal');
      expect(item.completedAt).toBeNull();
      expect(item.createdAt).toBe(MADE);
      expect(item.updatedAt).toBe(MADE);
    });

    // "Item colour: an Item can't carry a mark of your own" (issue 2152): a new Item has none, however the capture was made.
    it('has no colour', () => {
      expect(anItem().colour).toBeNull();
    });

    // Which of the two texts a message becomes is decided in
    // packages/shared/tests/unit/domain/item.test.ts; what is asked here is
    // that capture asks it, and keeps the message itself beside the answer.
    it('is named by what was captured, and keeps what was captured as well', () => {
      const item = anItem();
      expect(item.title).toBe('Make appointment with Novy');
      expect(item.description).toBeNull();
      expect(item.capturedMessage).toBe('Make appointment with Novy');
    });
  });
});

describe('Capture', () => {
  /**
   * L1: which of the store's two source columns an Item is written to is a
   * decision over the Item alone ("Save a Teams message to Cockpit", issue
   * 486). That the read puts the two back together is a query, and is proved
   * against a real store in apps/api/tests/integration/http/teams-ingress.test.ts.
   */
  describe('an item is written where the store can hold it, whatever it came in through', () => {
    it.each([
      { source: 'internal', column: 'internal', connector: null },
      // Every other source in the connector column, the frozen one keeping
      // `internal` - Gmail's as much as Teams' (issue 993).
      { source: 'gmail', column: 'internal', connector: 'gmail' },
      { source: 'teams', column: 'internal', connector: 'teams' },
      // An app's capture is written the same way, so a release that has never
      // heard of it reads an ordinary capture rather than an unknown source.
      { source: 'mcp', column: 'internal', connector: 'mcp' },
      // An old Gmail Item left as `mail` because it named no connector reads as
      // `mail`, and an edit writes that back where the read finds it.
      { source: 'mail', column: 'internal', connector: 'mail' },
    ])('writes $source as $column, naming $connector beside it', ({ source, column, connector }) => {
      const stored = asStored(anItem({ source }));

      expect([stored.source, stored.sourceConnector]).toEqual([column, connector]);
    });

    /**
     * The three whole-row writes in `runCommand` go through this, so an edit
     * to a saved Teams message must leave it a saved Teams message: without
     * the split it would clear `source_connector` and the Item would quietly
     * become an ordinary capture that happens to carry a link.
     */
    it('keeps a message saved from Teams named as one when it is edited', () => {
      const saved = anItem({ source: 'teams' });

      const edited = asStored(titled(saved, LATER, 'Review the Q3 plan'));

      expect(edited.title).toBe('Review the Q3 plan');
      expect([edited.source, edited.sourceConnector]).toEqual(['internal', 'teams']);
    });
  });
});

describe('Capture', () => {
  /**
   * L1: which workspace an item gets, and whether it gets one at all, is a
   * decision over the command and the item. That the Inbox then shows it in
   * every workspace, and stops, is a query and is proved against a real store
   * in apps/api/tests/integration/http/item-changes.test.ts.
   */
  describe('capture says where an item belongs, or that nobody has said yet', () => {
    it.each([
      {
        situation: 'a front door with no opinion, which is every one but the Capture page',
        asked: {},
        decided: true,
      },
      { situation: 'the Inbox’s own row, inside a workspace', asked: { workspaceDecided: true }, decided: true },
      {
        situation: 'the Capture page, left on Any workspace',
        asked: { workspaceDecided: false },
        decided: false,
      },
    ])('$situation', ({ asked, decided }) => {
      const item = captureItem(
        {
          ...request,
          ...asked,
          issuedAt: MADE,
          itemId: '018f0000-0000-7000-8000-000000000002',
          message: 'Make appointment with Novy',
        },
        'tenant-default',
      );
      expect(item.workspaceDecided).toBe(decided);
      // Either way it records the workspace it was captured from, which is
      // what a later router reads and what the foreign key needs.
      expect(item.workspaceId).toBe('ws-work');
    });
  });

  describe('an item gets its workspace the first time somebody says where it belongs, and keeps it', () => {
    const undecided = () => anItem({ workspaceDecided: false });

    it('takes the workspace it is put into, and stops belonging to none', () => {
      const settled = decideWorkspace(undecided(), 'ws-home', LATER);
      expect(settled).toEqual(expect.objectContaining({ workspaceId: 'ws-home', workspaceDecided: true }));
      expect(settled?.updatedAt).toBe(LATER);
    });

    it.each([
      { situation: 'put into the workspace it was captured from', into: 'ws-work' },
      { situation: 'put into another workspace', into: 'ws-home' },
    ])('$situation is still an answer', ({ into }) => {
      expect(decideWorkspace(undecided(), into, LATER)?.workspaceId).toBe(into);
    });

    /**
     * **The first answer wins, not the last one.** Everything else about an
     * item is last-write-wins on the command's clock; this is the one thing a
     * later command may not have an opinion about, because the question it
     * answers has already been answered.
     */
    it.each([
      { situation: 'moved again, later', at: LATEST },
      { situation: 'a command that was slow to arrive', at: MADE },
    ])('leaves an item that already belongs somewhere alone, $situation', ({ at }) => {
      expect(decideWorkspace(anItem(), 'ws-home', at)).toBeNull();
    });

    /**
     * A settling is never refused for being late - the question it answers has
     * nothing to be stale about - but `updatedAt` is what every other handler
     * measures staleness by, so it must not go backwards. Writing the command's
     * own clock into it would let commands they had rightly rejected through.
     */
    it.each([
      { situation: 'a settling made after the last change', at: LATEST, kept: LATEST },
      { situation: 'one that was slow to arrive', at: MADE, kept: LATER },
    ])('$situation leaves the time of the last change no earlier', ({ at, kept }) => {
      const undecided = anItem({ workspaceDecided: false, updatedAt: LATER });

      expect(decideWorkspace(undecided, 'ws-home', at)?.updatedAt).toBe(kept);
      // Late or not, it still answers the question.
      expect(decideWorkspace(undecided, 'ws-home', at)?.workspaceId).toBe('ws-home');
    });
  });
});

describe('Triage', () => {
  describe('finishing with an item, and taking that back', () => {
    it.each([
      { situation: 'finished with', act: (i: Item) => done(i, LATER, true), finished: LATER },
      {
        situation: 'finished with and then picked up again',
        act: (i: Item) => done(done(i, LATER, true)!, LATEST, false),
        finished: null,
      },
      {
        situation: 'dismissed after being finished with',
        act: (i: Item) => dismissed(done(i, LATER, true)!, LATEST, true),
        finished: LATER,
      },
    ])('says when it was $situation', ({ act, finished }) => {
      expect(act(anItem())?.completedAt).toBe(finished);
    });

    it('says when it was last changed, whichever way it went', () => {
      expect(done(anItem(), LATER, true)?.updatedAt).toBe(LATER);
      expect(done(anItem(), LATER, false)?.updatedAt).toBe(LATER);
    });
  });

  describe('how it ended rides on the finish, is cleared by reopening, and changes alone on a finished Item', () => {
    const doneWith = (item: Item, at: string, endingId?: string | null) =>
      applySetDone(item, { ...request, issuedAt: at, itemId: 'x', done: true, ...(endingId !== undefined && { endingId }) });
    const reopened = (item: Item, at: string) => applySetDone(item, { ...request, issuedAt: at, itemId: 'x', done: false });

    it.each([
      { situation: 'closed with an ending', act: (i: Item) => doneWith(i, LATER, 'rejected'), ending: 'rejected', finished: LATER },
      { situation: 'closed with none', act: (i: Item) => doneWith(i, LATER), ending: null, finished: LATER },
      { situation: 'reopened', act: (i: Item) => reopened(doneWith(i, LATER, 'rejected')!, LATEST), ending: null, finished: null },
      {
        situation: 'given another ending once finished, which keeps when it finished',
        act: (i: Item) => doneWith(doneWith(i, LATER, 'rejected')!, LATEST, 'withdrew'),
        ending: 'withdrew',
        finished: LATER,
      },
      {
        situation: 'finished plainly again, which leaves the ending a person chose',
        act: (i: Item) => doneWith(doneWith(i, LATER, 'rejected')!, LATEST),
        ending: 'rejected',
        finished: LATEST,
      },
      {
        situation: 'named null once finished, which takes the ending off and keeps when it finished',
        act: (i: Item) => doneWith(doneWith(i, LATER, 'rejected')!, LATEST, null),
        ending: null,
        finished: LATER,
      },
    ])('$situation', ({ act, ending, finished }) => {
      const result = act(anItem());
      expect({ ending: result?.endingId, finished: result?.completedAt }).toEqual({ ending, finished });
    });
  });

  /**
   * "Mark an item In progress, and see since when" (issue 568). Which of To
   * do, In progress or Done an item reads as is a pure decision over these two
   * times alone (`itemStatus`, `@cockpit/shared`); what is proved here is that
   * the two handlers write them the way that decision needs.
   */
  describe('starting work on an item, and taking that back', () => {
    it('records when it was started', () => {
      expect(started(anItem(), LATER, true)?.startedAt).toBe(LATER);
    });

    it('clears the start time, back to To do', () => {
      const begun = started(anItem(), LATER, true)!;
      expect(started(begun, LATEST, false)?.startedAt).toBeNull();
    });

    /**
     * A redelivered or repeated start is not a second start - the same
     * first-answer-wins rule `decideWorkspace` states for where an item
     * belongs.
     */
    it('leaves the start time unchanged when it is started again', () => {
      const begun = started(anItem(), LATER, true)!;
      expect(started(begun, LATEST, true)?.startedAt).toBe(LATER);
    });

    it.each([
      { situation: 'straight from To do', act: (i: Item) => done(i, LATEST, true), backTo: null },
      {
        situation: 'from In progress',
        act: (i: Item) => done(started(i, LATER, true)!, LATEST, true),
        backTo: LATER,
      },
    ])('keeps the start time undoing Done needs, finished with $situation', ({ act, backTo }) => {
      const finished = act(anItem())!;
      expect(done(finished, '2026-08-12T10:00:03.000Z', false)?.startedAt).toBe(backTo);
    });
  });

  /**
   * "Board view: setting an Item waiting takes it out of In progress" (issue
   * 1893): waiting is a flag beside the status, so the status handlers leave it
   * and only *Stop waiting* ends it here.
   */
  describe('changing the status keeps a wait, and only stopping it ends it', () => {
    const WAITING_SINCE = '2026-08-12T09:00:00.000Z';
    const waiting = (over: Partial<Item> = {}) => anItem({ waitingSince: WAITING_SINCE, ...over });

    it.each([
      { situation: 'In progress on a waiting Item', act: (i: Item) => started(i, LATER, true) },
      { situation: 'To do on a waiting In progress Item', act: (i: Item) => started(started(i, MADE, true)!, LATER, false) },
      { situation: 'Done and its undo', act: (i: Item) => done(done(i, LATER, true)!, LATEST, false) },
    ])('$situation leaves it waiting since the first day', ({ act }) => {
      expect(act(waiting())?.waitingSince).toBe(WAITING_SINCE);
    });

    it('stops waiting without touching the status, the start or the due date', () => {
      const item = waiting({ startedAt: MADE, dueDate: '2026-08-20' });

      const after = stoppedWaiting(item, LATER)!;

      expect({ waitingSince: after.waitingSince, startedAt: after.startedAt, dueDate: after.dueDate, updatedAt: after.updatedAt }).toEqual({
        waitingSince: null,
        startedAt: MADE,
        dueDate: '2026-08-20',
        updatedAt: LATER,
      });
    });

    it('writes nothing for an Item not waiting, which is what makes a second stop do nothing', () => {
      const after = stoppedWaiting(waiting(), LATER)!;

      expect(stoppedWaiting(after, LATEST)).toBeNull();
    });
  });

  /**
   * "Waiting for reply: ending a wait, or their reply in a followed
   * conversation, leaves the wrong due date" (issue 1952): ending a wait by
   * hand makes the Item due the reply delay from today, on the device's
   * calendar; without a delay the due date stays, which the undo of a wait
   * relies on.
   */
  describe('ending a wait by hand makes the Item due today plus the reply delay, on the device’s calendar', () => {
    const WAITING_SINCE = '2026-11-20T09:00:00.000Z';
    /** Monday 23 November, 10:00 in Brussels. */
    const MONDAY = '2026-11-23T09:00:00.000Z';
    const stoppedBy = (item: Item, at: string, replyDays: number, timeZone: string) =>
      applyStopWaiting(item, { ...request, issuedAt: at, itemId: 'x', replyDays, timeZone });

    it.each([
      { situation: 'a waiting Item due 25 Nov, delay 1', at: MONDAY, from: { dueDate: '2026-11-25' }, delay: 1, zone: 'Europe/Brussels', due: '2026-11-24' },
      { situation: 'delay 0, due today', at: MONDAY, from: { dueDate: '2026-11-25' }, delay: 0, zone: 'Europe/Brussels', due: '2026-11-23' },
      { situation: 'a waiting Item with no due date, given one', at: MONDAY, from: { dueDate: null }, delay: 1, zone: 'Europe/Brussels', due: '2026-11-24' },
      {
        situation: 'a time zone this runtime cannot read, counted from the UTC day rather than refused',
        at: '2026-11-22T23:30:00.000Z',
        from: { dueDate: '2026-11-25' },
        delay: 1,
        zone: 'Mars/Olympus_Mons',
        due: '2026-11-23',
      },
      {
        situation: 'issued at 00:30 in Brussels, still the day before in UTC, counted from Brussels’s day',
        at: '2026-11-22T23:30:00.000Z',
        from: { dueDate: '2026-11-25' },
        delay: 1,
        zone: 'Europe/Brussels',
        due: '2026-11-24',
      },
    ])('$situation: not waiting, due $due', ({ at, from, delay, zone, due }) => {
      const item = anItem({ waitingSince: WAITING_SINCE, startedAt: MADE, ...from });

      const after = stoppedBy(item, at, delay, zone)!;

      expect({ waiting: after.waitingSince, due: after.dueDate, started: after.startedAt, setAt: after.dueDateSetAt }).toEqual({
        waiting: null,
        due,
        started: MADE,
        setAt: at,
      });
    });

    it('ends the wait and leaves the due date where no delay is given', () => {
      const item = anItem({ waitingSince: WAITING_SINCE, dueDate: '2026-11-25' });

      const after = stoppedWaiting(item, MONDAY)!;

      expect({ waiting: after.waitingSince, due: after.dueDate }).toEqual({ waiting: null, due: '2026-11-25' });
    });
  });

  /**
   * "Board view: an Item's step in a process can't be recorded" (issue 1895):
   * a stage rides on a start, and the parent's State and consistency table says
   * what each change does to it.
   */
  describe('choosing a stage starts the Item and records the stage; To do, plain In progress and Done clear it', () => {
    const SCREENING = '018f0000-0000-7000-8000-0000000000a1';
    const INTERVIEW = '018f0000-0000-7000-8000-0000000000a2';
    const staged = (item: Item, at: string, stageId: string | null | undefined, isStarted = true) =>
      applySetStarted(item, {
        ...request,
        issuedAt: at,
        itemId: 'x',
        started: isStarted,
        ...(stageId !== undefined && { stageId }),
      })!;
    const AFTER = '2026-08-12T10:00:03.000Z';

    it.each([
      { situation: 'a stage on a To do Item', act: (i: Item) => staged(i, LATER, INTERVIEW), started: LATER, stage: INTERVIEW },
      {
        situation: 'another stage on a started Item',
        act: (i: Item) => staged(staged(i, LATER, SCREENING), LATEST, INTERVIEW),
        started: LATER,
        stage: INTERVIEW,
      },
      { situation: 'To do', act: (i: Item) => staged(staged(i, LATER, INTERVIEW), LATEST, undefined, false), started: null, stage: null },
      {
        situation: 'plain In progress on an Item in a stage',
        act: (i: Item) => staged(staged(i, LATER, INTERVIEW), LATEST, null),
        started: LATER,
        stage: null,
      },
      {
        situation: 'a start naming no stage, as an app that knows none sends',
        act: (i: Item) => staged(staged(i, LATER, INTERVIEW), LATEST, undefined),
        started: LATER,
        stage: INTERVIEW,
      },
      {
        situation: 'a start naming no stage on a To do Item still holding one, as a release rolled back leaves it',
        act: (i: Item) => staged({ ...i, stageId: INTERVIEW }, LATER, undefined),
        started: LATER,
        stage: null,
      },
      {
        situation: 'Done, then undo (where it lands is the command service’s to decide, from the Item’s Panels)',
        act: (i: Item) => done(done(staged(i, LATER, INTERVIEW), LATEST, true)!, AFTER, false)!,
        started: LATER,
        stage: null,
      },
      {
        situation: 'Done',
        act: (i: Item) => done(staged(i, LATER, INTERVIEW), LATEST, true)!,
        started: LATER,
        stage: null,
      },
    ])('$situation', ({ act, started: since, stage }) => {
      const after = act(anItem());
      expect({ startedAt: after.startedAt, stageId: after.stageId }).toEqual({ startedAt: since, stageId: stage });
    });

    it('a stage on a waiting Item puts it in the stage, still waiting', () => {
      const after = staged(anItem({ waitingSince: MADE }), LATER, INTERVIEW);
      expect({ stageId: after.stageId, waitingSince: after.waitingSince }).toEqual({ stageId: INTERVIEW, waitingSince: MADE });
    });
  });

  describe('a dismissed item leaves the lists but is never erased', () => {
    it('records when it was dismissed instead of dropping the item', () => {
      expect(dismissed(anItem(), LATER, true)?.deletedAt).toBe(LATER);
    });

    it('comes back when the dismissal is taken back, still yours to deal with', () => {
      const gone = dismissed(anItem(), LATER, true)!;
      const back = dismissed(gone, LATEST, false);

      // Nothing was erased, so what has to go is the record that it was
      // dismissed - without which a dismissal could never be undone.
      expect(back?.deletedAt).toBeNull();
      expect(back?.completedAt).toBeNull();
    });

    it('leaves an item that was finished with finished with when it comes back', () => {
      const finishedThenGone = dismissed(done(anItem(), LATER, true)!, LATEST, true)!;
      expect(dismissed(finishedThenGone, '2026-08-31T12:00:00.000Z', false)?.completedAt).toBe(LATER);
    });
  });
});

describe('Offline', () => {
  describe('a change made against an older version of an item is refused', () => {
    it.each([
      { situation: 'finishing with it', act: (i: Item) => done(i, LATER, true) },
      { situation: 'dismissing it', act: (i: Item) => dismissed(i, LATER, true) },
      { situation: 'starting it', act: (i: Item) => started(i, LATER, true) },
      { situation: 'stopping its wait', act: (i: Item) => stoppedWaiting({ ...i, waitingSince: MADE }, LATER) },
    ])('leaves the item alone rather than undoing the newer change when $situation', ({ act }) => {
      expect(act(anItem({ updatedAt: LATEST }))).toBeNull();
    });
  });
});

describe('Triage', () => {
  /**
   * L1: what a row's colour ramps from is a pure decision over the command
   * and the item ("Colour an action's own deadline as it approaches, and mark
   * it red once passed", issue 473). That the row itself reads it and draws
   * it is proved without a real clock in apps/web/tests/unit/dueDate.test.ts.
   */
  describe('setting an item’s due date records when it was set, for the row’s own colour to ramp from', () => {
    it('records the moment a due date is given, alongside the date itself', () => {
      const item = dueDated(anItem(), LATER, '2026-09-30');
      expect(item?.dueDate).toBe('2026-09-30');
      expect(item?.dueDateSetAt).toBe(LATER);
    });

    it('restarts the ramp when a due date is edited to another one', () => {
      const pushedOut = dueDated(dueDated(anItem(), LATER, '2026-09-30')!, LATEST, '2026-10-15');
      expect(pushedOut?.dueDate).toBe('2026-10-15');
      expect(pushedOut?.dueDateSetAt).toBe(LATEST);
    });

    it('clears both the date and when it was set, together', () => {
      const cleared = dueDated(dueDated(anItem(), LATER, '2026-09-30')!, LATEST, null);
      expect(cleared?.dueDate).toBeNull();
      expect(cleared?.dueDateSetAt).toBeNull();
    });
  });
});

describe('Capture', () => {
  /**
   * L1: whether a proposal may be written is a decision over the item and the
   * proposal, and nothing else. That the reading happens at all, and that the
   * store refuses the same write for the same reason, is proved against a real
   * store in apps/api/tests/integration/http/note-cleanup.test.ts.
   */
  describe('a captured note is named by Cockpit until you edit either text, and by you after that', () => {
    const proposed = (item: Item, readings: Item['readings'] = []) =>
      applyProposedTexts(item, {
        ...request,
        issuedAt: LATEST,
        itemId: item.id,
        title: 'Ask Novy about the Part 11 audit trail',
        description: 'A question about the Part 11 audit trail for the validation protocol.',
        readings: readings ?? [],
      });

    it.each([
      {
        situation: 'nothing has been edited since it was captured',
        before: (item: Item) => item,
        rewritten: true,
      },
      {
        situation: 'the title has been edited',
        before: (item: Item) => titled(item, LATER, 'Novy'),
        rewritten: false,
      },
      {
        situation: 'the description has been edited',
        before: (item: Item) => described(item, LATER, 'Mine to write'),
        rewritten: false,
      },
      {
        situation: 'Cockpit has already read the note once',
        before: (item: Item) => proposed(item)!,
        rewritten: true,
      },
    ])('is rewritten only where $situation', ({ before, rewritten }) => {
      const standing = before(anItem());

      const after = proposed(standing);

      expect(after === null).toBe(!rewritten);
      expect((after ?? standing).title).toBe(
        rewritten ? 'Ask Novy about the Part 11 audit trail' : standing.title,
      );
      expect((after ?? standing).description).toBe(
        rewritten
          ? 'A question about the Part 11 audit trail for the validation protocol.'
          : standing.description,
      );
    });

    /**
     * "Offer the other readings when a captured note says two things" (issue
     * 297): whatever readings ride along with a proposal land with it, and
     * nothing here is a proposal of its own to be refused separately.
     */
    it.each([
      {
        situation: 'the note supported more than one reading',
        readings: [{ title: 'Call in January', description: '', meaning: "'jan' is a month" }],
        offered: true,
      },
      { situation: 'the note had only the one reading', readings: [], offered: false },
    ])('reports readings only where $situation', ({ readings, offered }) => {
      const after = proposed(anItem(), readings)!;

      expect(after.readings).toEqual(offered ? readings : null);
    });

    it('stamps when it proposed the texts, unlike the mechanical write capture makes', () => {
      expect(anItem().textsProposedAt).toBeNull();
      expect(proposed(anItem())!.textsProposedAt).toBe(LATEST);
    });

    it('offers nothing once the texts are already somebody\'s own', () => {
      const settled = titled(anItem(), LATER, 'Mine');

      expect(proposed(settled, [{ title: 'Call in January', description: '', meaning: "'jan' is a month" }])).toBeNull();
      expect(settled.readings).toBeNull();
    });

    it.each([
      { situation: 'the title', edit: (item: Item) => titled(item, LATER, 'Mine') },
      { situation: 'the description', edit: (item: Item) => described(item, LATER, 'Mine') },
    ])('takes both texts over the first time you edit $situation', ({ edit }) => {
      expect(edit(anItem()).textsSettledAt).toBe(LATER);
    });

    it('stays taken over at the moment you first took it, not the last time you typed', () => {
      const mine = titled(anItem(), LATER, 'Mine');
      expect(described(mine, LATEST, 'Also mine').textsSettledAt).toBe(LATER);
    });

    /**
     * The rule the whole feature is judged against: what somebody actually said
     * is a record, and nothing here may rewrite it - not the reading, and not
     * the edits that follow it.
     */
    it.each([
      { situation: 'Cockpit has read it', after: (item: Item) => proposed(item)! },
      { situation: 'Cockpit has read it twice', after: (item: Item) => proposed(proposed(item)!)! },
      { situation: 'both texts have been edited', after: (item: Item) => described(titled(item, LATER, 'Mine'), LATEST, 'Also mine') },
    ])('keeps what was captured exactly as it was said once $situation', ({ after }) => {
      expect(after(anItem()).capturedMessage).toBe('Make appointment with Novy');
    });
  });

  /**
   * L1: what `applyProposedPanel` writes, unconditionally - whether it *may*
   * be written at all is answered before it runs, in `command-service.ts`
   * (the Panel is live, the Item is not yet filed anywhere), because neither
   * question is one this function could ask for itself. That half is proved
   * against a real store in apps/api/tests/integration/http/note-cleanup.test.ts
   * ("Propose where a captured note belongs, without filing it there", issue
   * 298).
   */
  describe('a proposed panel is written exactly as it was proposed', () => {
    const proposed = (item: Item, panelId: string | null, reason: string, fit?: 'clear' | 'closest') =>
      applyProposedPanel(item, { ...request, issuedAt: LATEST, itemId: item.id, panelId, reason, ...(fit ? { fit } : {}) });

    // "Propose the closest Panel at capture, and draw a less certain one dashed" (issue 1107).
    it.each([
      { situation: 'said to be the closest match', then: (item: Item) => proposed(item, 'panel-1', 'a reason', 'closest'), fit: 'closest' },
      { situation: 'said to be clear', then: (item: Item) => proposed(item, 'panel-1', 'a reason', 'clear'), fit: 'clear' },
      {
        situation: 'replaced by one that does not say',
        then: (item: Item) => proposed(proposed(item, 'panel-1', 'a reason', 'closest'), 'panel-2', 'another reason'),
        fit: null,
      },
      {
        situation: 'withdrawn',
        then: (item: Item) => proposed(proposed(item, 'panel-1', 'a reason', 'closest'), null, ''),
        fit: null,
      },
    ])('keeps how sure a proposal is when $situation', ({ then, fit }) => {
      expect(then(anItem()).proposedPanelFit).toBe(fit);
    });

    it('writes the panel and the reason, and touches nothing else', () => {
      const before = anItem();

      const after = proposed(before, 'panel-1', "it's a compliance question");

      expect(after.proposedPanelId).toBe('panel-1');
      expect(after.proposedPanelReason).toBe("it's a compliance question");
      expect(after.title).toBe(before.title);
      expect(after.description).toBe(before.description);
    });

    /**
     * "The system may replace what it proposed, never what a person settled"
     * (`decideWorkspace`'s own comment) - and a routing has no settled state
     * of its own to refuse into, unlike the two texts above: it is always
     * written, because whether it *should* be is a question this function
     * does not have the tables in front of it to ask.
     */
    it('replaces an earlier proposal without being asked', () => {
      const first = proposed(anItem(), 'panel-1', 'a first reason');

      const second = proposed(first, 'panel-2', 'a different reason');

      expect(second.proposedPanelId).toBe('panel-2');
      expect(second.proposedPanelReason).toBe('a different reason');
    });

    /**
     * `panelId: null` withdraws rather than proposing ("Re-propose the rest
     * of the inbox the moment you file one", issue 300): a settled filing's
     * refresh of the rest of its Workspace's Inbox can conclude that a Panel
     * it once proposed no longer fits, which this function answers the same
     * way it answers any other replacement - by writing what it was asked.
     */
    it('withdraws an earlier proposal when asked to, clearing the reason as well', () => {
      const first = proposed(anItem(), 'panel-1', 'a first reason');

      const withdrawn = applyProposedPanel(first, {
        ...request,
        issuedAt: LATEST,
        itemId: first.id,
        panelId: null,
        reason: '',
      });

      expect(withdrawn.proposedPanelId).toBeNull();
      expect(withdrawn.proposedPanelReason).toBeNull();
    });
  });
});

describe('Offline', () => {
  /**
   * Cockpit reading a note is not a change somebody made, so it must not make
   * their own change look old. Distinct from the rule above: that one is about
   * Cockpit refusing to write, this one is about what it leaves behind when it
   * does write.
   */
  describe('an edit made on another device still lands after Cockpit has read the note', () => {
    it('is applied rather than refused for being older than the reading', () => {
      const read = applyProposedTexts(anItem(), {
        ...request,
        issuedAt: '2026-08-12T10:00:05.000Z',
        itemId: '018f0000-0000-7000-8000-000000000002',
        title: 'Ask Novy about the appointment',
        description: 'Make an appointment with Novy.',
        readings: [],
      })!;

      // Typed a second after the capture, on a phone that only reached the
      // server after the reading had landed.
      expect(titled(read, LATER, 'Novy, appointment').title).toBe('Novy, appointment');
    });
  });
});

const prioritised = (item: Item, at: string, priority: Item['priority']) =>
  applySetPriority(item, { ...request, issuedAt: at, itemId: item.id, priority })!;

/**
 * "Read a priority you say when you capture" (issue 1076): the decision alone,
 * pure - which order a person's change and Cockpit's reading arrive in is the
 * integration tier's question (tests/integration/http/note-cleanup.test.ts).
 */
describe('Capture', () => {
  describe('a priority the note states is set only where you have not chosen one yourself', () => {
    it.each([
      { situation: 'nobody has touched the priority', item: () => anItem(), states: 'high' as const, expected: 'high' },
      {
        situation: 'you chose one in the Capture strip',
        item: () =>
          captureItem(
            { ...request, issuedAt: MADE, itemId: '018f0000-0000-7000-8000-000000000003', message: 'call bob', priority: 'normal' },
            'tenant-default',
          ),
        states: 'high' as const,
        expected: null,
      },
      { situation: 'you set one since', item: () => prioritised(anItem(), LATER, 'low'), states: 'high' as const, expected: null },
      {
        situation: 'you set one and cleared it again',
        item: () => prioritised(prioritised(anItem(), LATER, 'high'), LATEST, null),
        states: 'high' as const,
        expected: null,
      },
      {
        situation: 'it held one from before Cockpit recorded who set it',
        item: () => anItem({ priority: 'normal', prioritySetAt: null }),
        states: 'high' as const,
        expected: null,
      },
      { situation: 'the note states none', item: () => anItem(), states: undefined, expected: null },
    ])('when $situation', ({ item, states, expected }) => {
      const before = item();
      const read = applyProposedFields(
        before,
        {
          ...request,
          issuedAt: LATEST,
          itemId: before.id,
          ...(states === undefined ? {} : { priority: states }),
        },
        false,
      );

      expect(read?.set.priority ?? null).toBe(expected);
      if (read) {
        expect(read.item.priority).toBe(expected);
        // A reading is not a change somebody made, so a change of theirs with an
        // earlier clock is still newer than the item.
        expect(read.item.updatedAt).toBe(before.updatedAt);
      }
    });
  });
});

/**
 * "Read a due date you say when you capture, on your own calendar" (issue
 * 1077): the same decision for the due date, each field on its own marker -
 * the interleaving is the integration tier's (tests/integration/http/note-cleanup.test.ts).
 */
describe('Capture', () => {
  describe('a due date the note states is set only where you have not chosen one yourself', () => {
    it.each([
      { situation: 'nobody has touched the due date', item: () => anItem(), expected: '2026-08-14' },
      {
        situation: 'you chose one in the Capture strip',
        item: () =>
          captureItem(
            { ...request, issuedAt: MADE, itemId: '018f0000-0000-7000-8000-000000000003', message: 'call bob', dueDate: '2026-08-13' },
            'tenant-default',
          ),
        expected: null,
      },
      { situation: 'you set one since', item: () => dueDated(anItem(), LATER, '2026-08-20')!, expected: null },
      {
        situation: 'you set one and cleared it again',
        item: () => dueDated(dueDated(anItem(), LATER, '2026-08-20')!, LATEST, null)!,
        expected: null,
      },
      {
        situation: 'it held one from before Cockpit recorded who set it',
        item: () => anItem({ dueDate: '2026-08-20', dueDateChosenAt: null }),
        expected: null,
      },
      { situation: 'you chose only the priority', item: () => prioritised(anItem(), LATER, 'low'), expected: '2026-08-14' },
    ])('when $situation', ({ item, expected }) => {
      const before = item();
      const read = applyProposedFields(before, { ...request, issuedAt: LATEST, itemId: before.id, dueDate: '2026-08-14' }, false);

      expect(read?.set.dueDate ?? null).toBe(expected);
      if (read) {
        expect(read.item).toMatchObject({ dueDate: expected, dueDateSetAt: LATEST, dueDateChosenAt: null });
        expect(read.item.updatedAt).toBe(before.updatedAt);
      }
    });
  });
});
/**
 * "Give each email a Gmail or Outlook connection brings in a due date a set
 * number of days out" (issue 1409): a date a connection gave is not yours, so a
 * reading may replace it - the gate widens from none to none-or-the-connection's.
 * Which date the link recorded, and the reading's write against the real store,
 * are the integration tier's (tests/integration/connectors/due-date-from-the-connection.test.ts).
 */
describe('Capture', () => {
  describe('a date the connection gave is not yours: the reading replaces it, and never replaces yours', () => {
    const GIVEN = '2026-08-15';
    it.each([
      { situation: 'it holds no date', item: () => anItem(), open: true },
      {
        situation: 'it holds the date its connection gave, which you did not choose',
        item: () => anItem({ dueDate: GIVEN, dueDateSetAt: MADE, dueDateChosenAt: null }),
        open: true,
      },
      { situation: 'you set a date', item: () => dueDated(anItem(), LATER, GIVEN)!, open: false },
      { situation: 'you cleared the date', item: () => dueDated(dueDated(anItem(), LATER, GIVEN)!, LATEST, null)!, open: false },
      {
        situation: 'a reading replaced the date its connection gave',
        item: () => anItem({ dueDate: '2026-08-20', dueDateSetAt: LATER, dueDateChosenAt: null }),
        open: false,
      },
    ])('the gate, when $situation, is open: $open', ({ item, open }) => {
      expect(dueDateIsOpen(item(), GIVEN)).toBe(open);
    });

    it.each([
      { situation: 'it is the connection’s date', item: () => anItem({ dueDate: GIVEN, dueDateChosenAt: null }), expected: '2026-08-14' },
      { situation: 'you set one', item: () => dueDated(anItem(), LATER, GIVEN)!, expected: null },
    ])('a reading naming Friday, when $situation, sets it only if it is the connection’s', ({ item, expected }) => {
      const before = item();
      const read = applyProposedFields(
        before,
        { ...request, issuedAt: LATEST, itemId: before.id, dueDate: '2026-08-14' },
        false,
        GIVEN,
      );

      expect(read?.set.dueDate ?? null).toBe(expected);
      if (read) expect(read.item).toMatchObject({ dueDate: expected, dueDateSetAt: LATEST, dueDateChosenAt: null });
    });

    it('a date a source gives leaves the marker of your choice as it was, and one you give takes it', () => {
      const before = anItem();
      const asked = { ...request, issuedAt: LATER, itemId: before.id, dueDate: GIVEN };

      expect(applySetDueDate(before, asked, true)).toMatchObject({ dueDate: GIVEN, dueDateSetAt: LATER, dueDateChosenAt: null });
      expect(applySetDueDate(before, asked)).toMatchObject({ dueDate: GIVEN, dueDateChosenAt: LATER });
    });
  });
});

/**
 * "Settle an Any workspace capture in the workspace you name" (issue 1078): the
 * decision for the Workspace, which is filing's first-answer-wins rule - the
 * Workspace being live is the store's answer, and the write against the real
 * store is the integration tier's (tests/integration/http/note-cleanup.test.ts).
 */
describe('Capture', () => {
  describe('a workspace the note names settles an item captured to Any workspace, and only that', () => {
    it.each([
      {
        situation: 'captured to Any workspace and still in none',
        item: () => anItem({ workspaceDecided: false }),
        live: true,
        expected: 'ws-home',
      },
      { situation: 'captured inside a workspace', item: () => anItem(), live: true, expected: null },
      {
        situation: 'filed in a workspace before the reading landed',
        item: () => anItem({ workspaceDecided: true, workspaceId: 'ws-work' }),
        live: true,
        expected: null,
      },
      {
        situation: 'the workspace named is gone by the time it is written',
        item: () => anItem({ workspaceDecided: false }),
        live: false,
        expected: null,
      },
    ])('when $situation', ({ item, live, expected }) => {
      const before = item();
      const read = applyProposedFields(
        before,
        { ...request, issuedAt: LATEST, itemId: before.id, settleInWorkspaceId: 'ws-home' },
        live,
      );

      expect(read?.set.workspaceId ?? null).toBe(expected);
      if (read) {
        expect(read.item).toMatchObject({ workspaceId: expected, workspaceDecided: true });
        // A reading is not a change somebody made, as for every other field.
        expect(read.item.updatedAt).toBe(before.updatedAt);
      }
    });
  });
});

describe('Item editing', () => {
  describe('a Next action is stored trimmed, an empty one as none, and 200 characters whole', () => {
    it.each([
      { situation: 'set with spaces around the text', given: '  Call Tom  ', stored: 'Call Tom' },
      { situation: 'set to only spaces', given: '   ', stored: null },
      { situation: 'set with exactly 200 characters', given: 'a'.repeat(200), stored: 'a'.repeat(200) },
    ])('$situation', ({ given, stored }) => {
      expect(nextActed(anItem(), LATER, given).nextAction).toBe(stored);
    });

    it('is stored trimmed when it comes in with the capture', () => {
      const captured = captureItem(
        { ...request, issuedAt: MADE, itemId: '018f0000-0000-7000-8000-000000000003', message: 'Call Tom', nextAction: ' Ring him ' },
        'tenant-default',
      );
      expect(captured.nextAction).toBe('Ring him');
    });
  });

  describe('setting the Next action settles the texts, the way editing either does', () => {
    it('settles them the first time, and keeps the first moment after that', () => {
      const once = nextActed(anItem(), LATER, 'Call Tom');
      expect(once.textsSettledAt).toBe(LATER);
      expect(nextActed(once, LATEST, 'Call Tom again').textsSettledAt).toBe(LATER);
    });
  });
});

describe('Capture', () => {
  /**
   * "Item Next action: a captured note's next step stays buried in its text"
   * (issue 1791): the Next action is proposed with the texts and refused with
   * them, by the same decision, whichever command carries the reading.
   */
  describe('a Next action the note states is written with the texts, and never once they are yours', () => {
    const proposedWith = (item: Item, nextAction?: string) =>
      applyProposedTexts(item, {
        ...request,
        issuedAt: LATEST,
        itemId: item.id,
        title: 'Dinner with Steven',
        description: 'Dinner with Steven. Confirm 4 Feb.',
        readings: [],
        ...(nextAction === undefined ? {} : { nextAction }),
      });

    it.each([
      { situation: 'nothing was edited and the note stated a next step', before: (item: Item) => item, nextAction: 'Confirm 4 Feb to Steven', expected: 'Confirm 4 Feb to Steven' },
      { situation: 'nothing was edited and the note stated none', before: (item: Item) => item, nextAction: undefined, expected: null },
      { situation: 'the title was edited', before: (item: Item) => titled(item, LATER, 'Mine'), nextAction: 'Confirm 4 Feb to Steven', expected: null },
      { situation: 'the Next action was set by you', before: (item: Item) => nextActed(item, LATER, 'Mine'), nextAction: 'Confirm 4 Feb to Steven', expected: 'Mine' },
    ])('when $situation', ({ before, nextAction, expected }) => {
      const standing = before(anItem());

      const after = proposedWith(standing, nextAction);

      expect((after ?? standing).nextAction).toBe(expected);
    });

    describe('a note holding a pasted Teams link', () => {
      const LINK = {
        capturedFrom: { source: 'teams' as const, sourceId: 'msg-1', sourceLink: 'https://teams.microsoft.com/l/message/1' },
        capturedMessage: 'Can you confirm the dinner with Steven on 4 Feb?',
      };
      const aLinkRead = (item: Item, nextAction?: string) =>
        applyPastedLinkRead(item, {
          ...request,
          issuedAt: LATEST,
          itemId: item.id,
          ...LINK,
          texts: { title: 'Dinner with Steven', description: 'Confirm the dinner.', readings: [], ...(nextAction === undefined ? {} : { nextAction }) },
        });

      it.each([
        { situation: 'the texts are not settled', before: (item: Item) => item, expected: 'Confirm 4 Feb to Steven' },
        { situation: 'the texts are settled', before: (item: Item) => titled(item, LATER, 'Mine'), expected: null },
      ])('is written with the title and description only where $situation', ({ before, expected }) => {
        const after = aLinkRead(before(anItem({ source: 'internal', sourceId: null, sourceLink: null })), 'Confirm 4 Feb to Steven');

        expect(after!.nextAction).toBe(expected);
      });
    });
  });
});

describe('Item editing', () => {
  describe('an Item’s priority is what was last set, or none', () => {
    it('is set, then replaced, then cleared, each write later than the one before', () => {
      const high = prioritised(anItem(), LATER, 'high');
      expect(high).toMatchObject({ priority: 'high', updatedAt: LATER });
      expect(prioritised(high, LATEST, 'low').priority).toBe('low');
      expect(prioritised(high, LATEST, null).priority).toBeNull();
    });
  });

  describe('an Item’s colour is what was last set, or none', () => {
    const coloured = (item: Item, at: string, colour: Item['colour']) => applySetItemColour(item, { ...request, issuedAt: at, itemId: item.id, colour });

    it('is set, then replaced, then cleared, each write later than the one before', () => {
      const green = coloured(anItem(), LATER, 'green')!;
      expect(green).toMatchObject({ colour: 'green', updatedAt: LATER });
      expect(coloured(green, LATEST, 'rose')!.colour).toBe('rose');
      expect(coloured(green, LATEST, null)!.colour).toBeNull();
    });

    it('is not written by a write older than the Item’s last change', () => {
      expect(coloured(anItem({ updatedAt: LATEST }), LATER, 'green')).toBeNull();
    });
  });
});
