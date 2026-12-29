import { describe, expect, it } from 'vitest';
import { CARD_HEIGHT, CARD_WIDTHS, PLACED_GAP_X, PLACED_GAP_Y, cardWidthFor, WORKSPACE_THEMES, attachmentSchema, cardIdFor, filingsThatFile, itemSchema, itemStatus, itemsInTheInbox, type AgentRun, type Attachment, type Item, type Workspace, type WorkspaceList, type WorkspaceSnapshot } from '@cockpit/shared';
import type { CommandArgs } from '../../src/api/queries';
import { createChangeQueue } from '../../src/changeQueue';
import { DRAWN_AHEAD, drawnAhead, drawnOver, listDrawnOver, noSnapshotYet, type Drawn } from '../../src/drawnAhead';
// Fetched by a Workspace holding Items in Items; here, loaded with the cases that draw them.
import '../../src/childrenDrawnAhead';
import { forgetEndedRuns, rememberEnded } from '../../src/endedRuns';
import { itemsThatMayBeDuplicates } from '../../src/duplicates';

/**
 * F1: what the screen shows of a change before the server has answered it -
 * a copy and a change in, a copy out. That it is shown within 100 ms on each
 * surface is tests/unit/components/ChangesAtOnce.test.tsx.
 */

const AT = '2026-10-20T09:00:00.000Z';
const BART = '11111111-1111-7111-8111-000000000001';
/** Two stages of a list, as `set_started` names them (issue 1895). */
const SCREENING = '11111111-1111-7111-8111-0000000000a1';
const INTERVIEW = '11111111-1111-7111-8111-0000000000a2';
const LISA = '11111111-1111-7111-8111-000000000002';

function anItem(id: string, over: Partial<Item> = {}): Item {
  return {
    id,
    title: `Item ${id.slice(-1)}`,
    description: null,
    nextAction: null,
    completedAt: null,
    startedAt: null,
    priority: null,
    dueDate: null,
    ...over,
  } as unknown as Item;
}

const workspace = (items: Item[]): WorkspaceSnapshot => ({ items, filings: [], panels: [] }) as unknown as WorkspaceSnapshot;

const envelope = (itemId: string) => ({ commandId: 'c1', issuedAt: AT, workspaceId: 'ws-work', itemId });

const read = (copy: WorkspaceSnapshot, id: string) => copy.items.find((item) => item.id === id);

describe('Item editing', () => {
  describe('a change to an Item shows the moment it is made, before the server has answered', () => {
    it.each([
      {
        situation: 'marking it done',
        change: { name: 'set_done', payload: { ...envelope(BART), done: true } } as CommandArgs,
        from: {},
        shown: (item: Item) => itemStatus(item),
        expected: 'done',
      },
      {
        situation: 'reopening what was done',
        change: { name: 'set_done', payload: { ...envelope(BART), done: false } } as CommandArgs,
        from: { completedAt: '2026-10-19T09:00:00.000Z' },
        shown: (item: Item) => itemStatus(item),
        expected: 'to_do',
      },
      {
        situation: 'starting it',
        change: { name: 'set_started', payload: { ...envelope(BART), started: true } } as CommandArgs,
        from: {},
        shown: (item: Item) => itemStatus(item),
        expected: 'in_progress',
      },
      {
        situation: 'taking it back to To do',
        change: { name: 'set_started', payload: { ...envelope(BART), started: false } } as CommandArgs,
        from: { startedAt: '2026-10-19T09:00:00.000Z' },
        shown: (item: Item) => itemStatus(item),
        expected: 'to_do',
      },
      {
        situation: 'waiting for a reply, due three days on',
        change: { name: 'wait_for_reply', payload: { ...envelope(BART), days: 3, timeZone: 'Europe/Brussels' } } as CommandArgs,
        from: { dueDate: '2026-12-01' },
        shown: (item: Item) => [itemStatus(item), item.waitingSince, item.dueDate],
        expected: ['to_do', AT, '2026-10-23'],
      },
      {
        situation: 'waiting again, since the day it first waited',
        change: { name: 'wait_for_reply', payload: { ...envelope(BART), days: 7, timeZone: 'Europe/Brussels' } } as CommandArgs,
        from: { waitingSince: '2026-10-13T09:00:00.000Z', dueDate: '2026-10-16' },
        shown: (item: Item) => [item.waitingSince, item.dueDate],
        expected: ['2026-10-13T09:00:00.000Z', '2026-10-27'],
      },
      {
        situation: 'taking a waiting Item back to To do, which stays waiting',
        change: { name: 'set_started', payload: { ...envelope(BART), started: false } } as CommandArgs,
        from: { startedAt: '2026-10-18T09:00:00.000Z', waitingSince: '2026-10-19T09:00:00.000Z' },
        shown: (item: Item) => [itemStatus(item), item.waitingSince],
        expected: ['to_do', '2026-10-19T09:00:00.000Z'],
      },
      {
        situation: 'starting a waiting Item, which stays waiting',
        change: { name: 'set_started', payload: { ...envelope(BART), started: true } } as CommandArgs,
        from: { waitingSince: '2026-10-19T09:00:00.000Z' },
        shown: (item: Item) => [itemStatus(item), item.waitingSince],
        expected: ['in_progress', '2026-10-19T09:00:00.000Z'],
      },
      {
        situation: 'stopping a wait, drawn not waiting at once',
        change: { name: 'stop_waiting', payload: { ...envelope(BART) } } as CommandArgs,
        from: { startedAt: '2026-10-18T09:00:00.000Z', waitingSince: '2026-10-19T09:00:00.000Z', dueDate: '2026-10-25' },
        shown: (item: Item) => [itemStatus(item), item.waitingSince, item.dueDate],
        expected: ['in_progress', null, '2026-10-25'],
      },
      // "Waiting for reply: ending a wait… leaves the wrong due date" (issue 1952).
      {
        situation: 'stopping a wait with the reply delay, drawn due that many days on at once',
        change: { name: 'stop_waiting', payload: { ...envelope(BART), replyDays: 1, timeZone: 'Europe/Brussels' } } as CommandArgs,
        from: { startedAt: '2026-10-18T09:00:00.000Z', waitingSince: '2026-10-19T09:00:00.000Z', dueDate: '2026-10-25' },
        shown: (item: Item) => [itemStatus(item), item.waitingSince, item.dueDate],
        expected: ['in_progress', null, '2026-10-21'],
      },
      {
        situation: 'stopping a wait with a reply delay of 0, drawn due today',
        change: { name: 'stop_waiting', payload: { ...envelope(BART), replyDays: 0, timeZone: 'Europe/Brussels' } } as CommandArgs,
        from: { waitingSince: '2026-10-19T09:00:00.000Z', dueDate: null },
        shown: (item: Item) => [item.waitingSince, item.dueDate],
        expected: [null, '2026-10-20'],
      },
      // "Board view: an Item's step in a process can't be recorded" (issue 1895).
      {
        situation: 'a stage picked',
        change: { name: 'set_started', payload: { ...envelope(BART), started: true, stageId: INTERVIEW } } as CommandArgs,
        from: {},
        shown: (item: Item) => [itemStatus(item), item.stageId],
        expected: ['in_progress', INTERVIEW],
      },
      {
        situation: 'another stage picked, keeping when it first started',
        change: { name: 'set_started', payload: { ...envelope(BART), started: true, stageId: INTERVIEW } } as CommandArgs,
        from: { startedAt: '2026-10-19T09:00:00.000Z', stageId: SCREENING },
        shown: (item: Item) => [item.startedAt, item.stageId],
        expected: ['2026-10-19T09:00:00.000Z', INTERVIEW],
      },
      {
        situation: 'plain In progress picked on an Item in a stage',
        change: { name: 'set_started', payload: { ...envelope(BART), started: true, stageId: null } } as CommandArgs,
        from: { startedAt: '2026-10-19T09:00:00.000Z', stageId: INTERVIEW },
        shown: (item: Item) => [itemStatus(item), item.stageId],
        expected: ['in_progress', null],
      },
      {
        situation: 'To do on an Item in a stage',
        change: { name: 'set_started', payload: { ...envelope(BART), started: false } } as CommandArgs,
        from: { startedAt: '2026-10-19T09:00:00.000Z', stageId: INTERVIEW },
        shown: (item: Item) => [itemStatus(item), item.stageId],
        expected: ['to_do', null],
      },
      {
        situation: 'a priority',
        change: { name: 'set_priority', payload: { ...envelope(BART), priority: 'high' } } as CommandArgs,
        from: {},
        shown: (item: Item) => item.priority,
        expected: 'high',
      },
      {
        situation: 'clearing a priority',
        change: { name: 'set_priority', payload: { ...envelope(BART), priority: null } } as CommandArgs,
        from: { priority: 'low' as const },
        shown: (item: Item) => item.priority,
        expected: null,
      },
      // "Item categories: an Item can't be given a category" (issue 1997).
      {
        situation: 'a category',
        change: { name: 'set_item_category', payload: { ...envelope(BART), category: 'Natuur' } } as CommandArgs,
        from: {},
        shown: (item: Item) => item.category,
        expected: 'Natuur',
      },
      {
        situation: 'no category',
        change: { name: 'set_item_category', payload: { ...envelope(BART), category: null } } as CommandArgs,
        from: { category: 'Natuur' },
        shown: (item: Item) => item.category,
        expected: null,
      },
      // "Item colour: an Item can't carry a mark of your own" (issue 2152).
      {
        situation: 'a colour',
        change: { name: 'set_item_colour', payload: { ...envelope(BART), colour: 'green' } } as CommandArgs,
        from: {},
        shown: (item: Item) => item.colour,
        expected: 'green',
      },
      {
        situation: 'no colour',
        change: { name: 'set_item_colour', payload: { ...envelope(BART), colour: null } } as CommandArgs,
        from: { colour: 'green' as const },
        shown: (item: Item) => item.colour,
        expected: null,
      },
      // "Recurring items: there is no way to make an Item repeat from the Item itself" (issue 2234): the chip and the row's ↻ at once.
      {
        situation: 'a schedule on an Item with a due date, counting from it',
        change: { name: 'set_repeat', payload: { ...envelope(BART), repeat: { frequency: 'weekly', timeZone: 'UTC' } } } as CommandArgs,
        from: { dueDate: '2026-10-21' },
        shown: (item: Item) => [item.repeatFrequency, item.repeatAnchorOn],
        expected: ['weekly', '2026-10-21'],
      },
      {
        situation: 'another frequency on an Item that repeats, still counting from the day it did',
        change: { name: 'set_repeat', payload: { ...envelope(BART), repeat: { frequency: 'monthly', timeZone: 'UTC' } } } as CommandArgs,
        from: { dueDate: '2026-11-05', repeatFrequency: 'weekly' as const, repeatAnchorOn: '2026-10-21', repeatTimeZone: 'UTC' },
        shown: (item: Item) => [item.repeatFrequency, item.repeatAnchorOn],
        expected: ['monthly', '2026-10-21'],
      },
      {
        situation: 'a schedule stopped',
        change: { name: 'set_repeat', payload: { ...envelope(BART), repeat: null } } as CommandArgs,
        from: { dueDate: '2026-10-21', repeatFrequency: 'weekly' as const, repeatAnchorOn: '2026-10-21', repeatTimeZone: 'UTC' },
        shown: (item: Item) => [item.repeatFrequency, item.repeatAnchorOn, item.repeatTimeZone],
        expected: [null, null, null],
      },
      {
        situation: 'a new due date on an Item that repeats, moving the day it counts from',
        change: { name: 'set_due_date', payload: { ...envelope(BART), dueDate: '2026-10-23' } } as CommandArgs,
        from: { dueDate: '2026-10-21', repeatFrequency: 'weekly' as const, repeatAnchorOn: '2026-10-21', repeatTimeZone: 'UTC' },
        shown: (item: Item) => [item.dueDate, item.repeatAnchorOn],
        expected: ['2026-10-23', '2026-10-23'],
      },
      {
        situation: 'a due date cleared on an Item that repeats, leaving the day it counts from',
        change: { name: 'set_due_date', payload: { ...envelope(BART), dueDate: null } } as CommandArgs,
        from: { dueDate: '2026-10-21', repeatFrequency: 'weekly' as const, repeatAnchorOn: '2026-10-21', repeatTimeZone: 'UTC' },
        shown: (item: Item) => [item.dueDate, item.repeatAnchorOn],
        expected: [null, '2026-10-21'],
      },
      {
        situation: 'a due date',
        change: { name: 'set_due_date', payload: { ...envelope(BART), dueDate: '2026-10-21' } } as CommandArgs,
        from: {},
        shown: (item: Item) => item.dueDate,
        expected: '2026-10-21',
      },
      {
        situation: 'a title',
        change: { name: 'set_title', payload: { ...envelope(BART), title: 'Reply to Bart today' } } as CommandArgs,
        from: {},
        shown: (item: Item) => item.title,
        expected: 'Reply to Bart today',
      },
      {
        situation: 'a description',
        change: { name: 'set_description', payload: { ...envelope(BART), description: 'Ask about the tolerances' } } as CommandArgs,
        from: {},
        shown: (item: Item) => item.description,
        expected: 'Ask about the tolerances',
      },
      {
        situation: 'a next action, as the row draws it',
        change: { name: 'set_next_action', payload: { ...envelope(BART), nextAction: ' Call Bart ' } } as CommandArgs,
        from: {},
        shown: (item: Item) => item.nextAction,
        expected: 'Call Bart',
      },
      {
        situation: 'a next action emptied, which is none',
        change: { name: 'set_next_action', payload: { ...envelope(BART), nextAction: '' } } as CommandArgs,
        from: { nextAction: 'Call Bart' },
        shown: (item: Item) => item.nextAction,
        expected: null,
      },
    ])('$situation', ({ change, from, shown, expected }) => {
      const copy = workspace([anItem(BART, from), anItem(LISA)]);

      const drawn = drawnAhead(copy, change);

      expect(shown(read(drawn, BART)!)).toEqual(expected);
      // The other Item and the copy the server sent are as they were.
      expect(read(drawn, LISA)).toEqual(read(copy, LISA));
      expect(shown(read(copy, BART)!)).not.toEqual(expected);
    });

    describe('stop following', () => {
      const followed = (itemId: string) => ({ itemId, source: 'gmail', conversationId: `t-${itemId}`, link: 'https://mail.example/t' }) as never;
      const stop = (itemId: string) => ({ name: 'stop_following', payload: envelope(itemId) }) as CommandArgs;

      it('draws the Item following nothing and not waiting at once, its status and due date as they were, and another Item’s email untouched', () => {
        const copy = {
          ...workspace([anItem(BART, { startedAt: '2026-10-18T09:00:00.000Z', waitingSince: '2026-10-19T09:00:00.000Z', dueDate: '2026-10-25' }), anItem(LISA)]),
          conversations: [followed(BART), followed(LISA)],
        } as unknown as WorkspaceSnapshot;

        const drawn = drawnAhead(copy, stop(BART));

        expect(drawn.conversations?.map((one) => one.itemId)).toEqual([LISA]);
        expect([itemStatus(read(drawn, BART)!), read(drawn, BART)?.waitingSince, read(drawn, BART)?.dueDate]).toEqual(['in_progress', null, '2026-10-25']);
      });

      it('draws nothing for an Item that follows nothing and does not wait', () => {
        const copy = workspace([anItem(BART)]);

        expect(drawnAhead(copy, stop(BART))).toBe(copy);
      });
    });

    describe('follow an email', () => {
      const MAILBOX = 'src-gmail';
      const held = (itemId: string, conversationId: string) => ({ itemId, source: 'gmail', conversationId, link: 'https://mail.example/t' }) as never;
      const pick = (itemId: string, over: Record<string, unknown> = {}) =>
        ({
          name: 'follow_email',
          payload: {
            ...envelope(itemId),
            sourceAccountId: MAILBOX,
            conversationId: 't-lawn',
            link: 'https://mail.google.com/mail/#all/t-lawn',
            byYou: true,
            person: 'Bart',
            at: '2026-10-20T08:00:00.000Z',
            excerpt: 'Can you start in March?',
            ...over,
          },
        }) as CommandArgs;
      const copyOf = (items: Item[], conversations: unknown[] = []) =>
        ({
          ...workspace(items),
          mailboxes: [{ sourceAccountId: MAILBOX, connectorId: 'gmail', name: 'Anna' }],
          conversations,
          followUpDays: 3,
          replyDays: 1,
        }) as unknown as WorkspaceSnapshot;

      it('draws an email you wrote as the email line, Waiting for reply since now, due the follow-up delay on', () => {
        const drawn = drawnAhead(copyOf([anItem(BART)]), pick(BART));

        expect(drawn.conversations).toEqual([
          expect.objectContaining({ itemId: BART, source: 'gmail', conversationId: 't-lawn', lastBy: 'you', withWhom: 'Bart', lastFrom: null }),
        ]);
        expect([read(drawn, BART)?.waitingSince, read(drawn, BART)?.dueDate]).toEqual([AT, '2026-10-23']);
      });

      it('draws an email received as theirs, To do and not waiting, due the reply delay on, whatever the status was', () => {
        const copy = copyOf([anItem(BART, { startedAt: '2026-10-18T09:00:00.000Z', waitingSince: '2026-10-19T09:00:00.000Z' })]);

        const drawn = drawnAhead(copy, pick(BART, { byYou: false, person: 'Sofie Maes' }));

        expect(drawn.conversations).toEqual([expect.objectContaining({ lastBy: 'them', lastFrom: 'Sofie Maes', withWhom: 'Sofie Maes' })]);
        expect([itemStatus(read(drawn, BART)!), read(drawn, BART)?.waitingSince, read(drawn, BART)?.dueDate]).toEqual(['to_do', null, '2026-10-21']);
      });

      it('takes the email from another Item at once, ending its wait and keeping its due date, and leaves its other emails', () => {
        const copy = copyOf(
          [anItem(BART), anItem(LISA, { waitingSince: '2026-10-19T09:00:00.000Z', dueDate: '2026-10-25' })],
          [held(LISA, 't-lawn'), held(BART, 't-old')],
        );

        const drawn = drawnAhead(copy, pick(BART));

        expect(drawn.conversations?.map((one) => [one.itemId, one.conversationId])).toEqual([[BART, 't-lawn']]);
        expect([read(drawn, LISA)?.waitingSince, read(drawn, LISA)?.dueDate]).toEqual([null, '2026-10-25']);
      });

      it('leaves another conversation of another Item alone', () => {
        const copy = copyOf([anItem(BART), anItem(LISA)], [held(LISA, 't-else')]);

        expect(drawnAhead(copy, pick(BART)).conversations?.map((one) => one.itemId)).toEqual([LISA, BART]);
      });

      it('draws the status alone where the Workspace holds no mailbox it can name the source from', () => {
        const copy = { ...copyOf([anItem(BART)]), mailboxes: [] } as unknown as WorkspaceSnapshot;

        const drawn = drawnAhead(copy, pick(BART));

        expect(drawn.conversations).toEqual([]);
        expect(read(drawn, BART)?.waitingSince).toBe(AT);
      });
    });

    it('moves no due date for a stop of a wait on an Item no longer waiting, as the server writes nothing', () => {
      const copy = workspace([anItem(BART, { waitingSince: null, dueDate: '2026-10-25' }), anItem(LISA)]);
      const change = { name: 'stop_waiting', payload: { ...envelope(BART), replyDays: 1, timeZone: 'Europe/Brussels' } } as CommandArgs;

      expect(read(drawnAhead(copy, change), BART)?.dueDate).toBe('2026-10-25');
    });

    it.each([
      { situation: 'with no Panel and no parent left, since a card files it', filed: false, held: false, cardsLeft: 1 },
      { situation: 'still filed on a Panel', filed: true, held: false, cardsLeft: 1 },
      { situation: 'still inside an Item', filed: false, held: true, cardsLeft: 1 },
    ])('keeps a finished Item’s card on its board as it is reopened $situation', ({ filed, held, cardsLeft }) => {
      const copy = {
        ...workspace([anItem(BART, { completedAt: '2026-10-19T09:00:00.000Z' }), anItem(LISA)]),
        filings: filed ? [{ itemId: BART, panelId: 'p1', position: 0 }] : [],
        children: held ? [{ parentId: LISA, childId: BART, position: 0 }] : [],
        whiteboards: {
          layouts: [],
          boxes: [],
          cards: [
            { id: 'card-bart', panelId: 'board', itemId: BART, boxId: null, x: 0, y: 0 },
            { id: 'card-lisa', panelId: 'board', itemId: LISA, boxId: null, x: 0, y: 0 },
          ],
          lineKinds: [],
          links: [],
          lines: [],
        },
      } as unknown as WorkspaceSnapshot;

      const reopened = drawnAhead(copy, { name: 'set_done', payload: { ...envelope(BART), done: false } } as CommandArgs);

      expect(reopened.whiteboards!.cards.filter((card) => card.itemId === BART)).toHaveLength(cardsLeft);
      expect(reopened.whiteboards!.cards.filter((card) => card.itemId === LISA)).toHaveLength(1);
    });

    /** "Endings: closing an Item records nothing about how it ended" (issue 1956): drawn as the server writes it. */
    it('draws the ending it was closed with at once, changes only the ending on a finished Item, and clears it on reopening', () => {
      const REJECTED = '11111111-1111-7111-8111-0000000000e1';
      const WITHDREW = '11111111-1111-7111-8111-0000000000e2';
      const LATER = '2026-10-20T09:00:05.000Z';
      const closeWith = (copy: WorkspaceSnapshot, endingId?: string, issuedAt = AT) =>
        drawnAhead(copy, { name: 'set_done', payload: { ...envelope(BART), issuedAt, done: true, ...(endingId && { endingId }) } } as CommandArgs);

      const closed = closeWith(workspace([anItem(BART, { stageId: INTERVIEW, startedAt: AT })]), REJECTED);
      const changed = closeWith(closed, WITHDREW, LATER);
      const plain = closeWith(closed, undefined, LATER);
      const reopened = drawnAhead(closed, { name: 'set_done', payload: { ...envelope(BART), done: false } } as CommandArgs);

      expect(read(closed, BART)).toMatchObject({ completedAt: AT, endingId: REJECTED, stageId: null });
      expect(read(changed, BART)).toMatchObject({ completedAt: AT, endingId: WITHDREW });
      expect(read(plain, BART)).toMatchObject({ endingId: REJECTED });
      expect(read(reopened, BART)).toMatchObject({ completedAt: null, endingId: null, stageId: null });
    });

    /** "Item status: a closed Item keeps the stage it left from…" (issue 2136): a close clears the stage, an Undo carries it back, and a reopen naming none lands where the store does. */
    describe('a closed Item holds no stage, and a reopen is drawn where the store lands it', () => {
      const OFFER = '11111111-1111-7111-8111-0000000000a3';
      const LIST = { id: 'list-1', stages: [{ id: SCREENING, name: 'Screening', deleted: false }, { id: INTERVIEW, name: 'Interview', deleted: false }, { id: OFFER, name: 'Offer', deleted: false }], endings: [] };
      const staged = (over: Partial<Item>, panel: Record<string, unknown> = {}, lists: unknown[] = [LIST]) =>
        ({
          ...workspace([anItem(BART, over)]),
          stageLists: lists,
          panels: [{ id: 'p1', kind: 'items', stageListId: 'list-1', ...panel }],
          filings: [{ itemId: BART, panelId: 'p1', position: 0 }],
        }) as unknown as WorkspaceSnapshot;
      const reopen = (copy: WorkspaceSnapshot, stageId?: string) =>
        drawnAhead(copy, { name: 'set_done', payload: { ...envelope(BART), done: false, ...(stageId && { stageId }) } } as CommandArgs);
      const closed = { startedAt: AT, completedAt: '2026-10-19T09:00:00.000Z' };

      it('closing draws it with no stage', () => {
        const done = drawnAhead(staged({ startedAt: AT, stageId: INTERVIEW }), { name: 'set_done', payload: { ...envelope(BART), done: true } } as CommandArgs);

        expect(read(done, BART)).toMatchObject({ completedAt: AT, stageId: null });
      });

      it('an Undo carrying the stage draws it back there before the server answers', () => {
        expect(read(reopen(staged(closed), INTERVIEW), BART)).toMatchObject({ completedAt: null, stageId: INTERVIEW });
      });

      it.each([
        { situation: 'its list’s first live step, where it had been started', copy: staged(closed), stageId: SCREENING },
        { situation: 'plain In progress, where its Panel follows no list', copy: staged(closed, { stageListId: null }), stageId: null },
        { situation: 'plain In progress, where every step is deleted', copy: staged(closed, {}, [{ ...LIST, stages: LIST.stages.map((stage) => ({ ...stage, deleted: true })) }]), stageId: null },
        { situation: 'its list’s first live step, for a row closed before closing cleared a stage', copy: staged({ ...closed, stageId: OFFER }), stageId: SCREENING },
        { situation: 'To do, where it was never started', copy: staged({ completedAt: closed.completedAt }), stageId: null },
      ])('a reopen naming no step is drawn at $situation', ({ copy, stageId }) => {
        const drawn = read(reopen(copy), BART);

        expect(drawn).toMatchObject({ completedAt: null, stageId });
        expect(drawn!.startedAt === null).toBe(copy.items[0]!.startedAt === null);
      });
    });

    it('moves the done count of the Item holding it as it is finished and reopened', () => {
      const copy = {
        ...workspace([anItem(BART), anItem(LISA, { childrenCount: 1, childrenDone: 0 })]),
        children: [{ parentId: LISA, childId: BART, position: 0 }],
      };

      const finished = drawnAhead(copy, { name: 'set_done', payload: { ...envelope(BART), done: true } } as CommandArgs);
      const reopened = drawnAhead(finished, { name: 'set_done', payload: { ...envelope(BART), done: false } } as CommandArgs);

      expect(read(finished, LISA)).toMatchObject({ childrenCount: 1, childrenDone: 1 });
      expect(read(reopened, LISA)).toMatchObject({ childrenCount: 1, childrenDone: 0 });
    });

    it('puts what a dismissed parent held back in the Inbox, and counts a dismissed child out of its parent', () => {
      const CHILD = '11111111-1111-7111-8111-000000000003';
      const copy = {
        ...workspace([anItem(BART, { childrenCount: 1, childrenDone: 0 }), anItem(LISA, { childrenCount: 1, childrenDone: 0 }), anItem(CHILD)]),
        children: [
          { parentId: BART, childId: CHILD, position: 0 },
          { parentId: LISA, childId: BART, position: 0 },
        ],
      };

      const parentGone = drawnAhead(copy, { name: 'set_dismissed', payload: { ...envelope(BART), dismissed: true } } as CommandArgs);

      expect(itemsInTheInbox(parentGone.items, [], parentGone.children).map((item) => item.id)).toContain(CHILD);
      expect(read(parentGone, LISA)).toMatchObject({ childrenCount: 0, childrenDone: 0 });
    });

    it('takes a dismissed Item out of the Workspace', () => {
      const copy = workspace([anItem(BART), anItem(LISA)]);

      const drawn = drawnAhead(copy, { name: 'set_dismissed', payload: { ...envelope(BART), dismissed: true } });

      expect(drawn.items.map((item) => item.id)).toEqual([LISA]);
      expect(copy.items).toHaveLength(2);
    });

    it.each([
      {
        situation: 'a change to an Item the copy does not hold',
        change: { name: 'set_priority', payload: { ...envelope('11111111-1111-7111-8111-000000000099'), priority: 'high' } } as CommandArgs,
      },
      {
        situation: 'a dismissal taken back, which has no copy of the Item to draw it from',
        change: { name: 'set_dismissed', payload: { ...envelope(BART), dismissed: false } } as CommandArgs,
      },
      {
        situation: 'a change the screen does not draw ahead',
        change: { name: 'rename_panel', payload: { ...envelope(BART), panelId: 'p-1', name: 'Today' } } as unknown as CommandArgs,
      },
    ])('leaves the copy as it is for $situation', ({ change }) => {
      const copy = workspace([anItem(BART)]);

      expect(drawnAhead(copy, change)).toBe(copy);
    });

    it('draws each of several changes over the one before, so the later one wins', () => {
      const copy = workspace([anItem(BART)]);

      const drawn = drawnOver(copy, [
        { name: 'set_priority', payload: { ...envelope(BART), priority: 'high' } },
        { name: 'set_title', payload: { ...envelope(BART), title: 'Reply to Bart' } },
        { name: 'set_priority', payload: { ...envelope(BART), priority: 'low' } },
      ]);

      expect(read(drawn, BART)).toMatchObject({ priority: 'low', title: 'Reply to Bart' });
    });
  });
});

const WORK = 'ws-work';
const FALCON = 'p-falcon';
const ANNA = 'p-anna';
const PARENT = '11111111-1111-7111-8111-000000000003';

/** A Workspace with these Items and filings, each filing as `[panel, item]` in the order the Panel holds them. */
const filedWorkspace = (items: Item[], filings: [string, string][], id = WORK): WorkspaceSnapshot =>
  ({
    workspace: { id },
    items,
    filings: filings.map(([panelId, itemId], position) => ({ panelId, itemId, position })),
    panels: [{ id: FALCON }, { id: ANNA }],
  }) as unknown as WorkspaceSnapshot;

const orderOn = (copy: WorkspaceSnapshot, panelId: string) =>
  copy.filings
    .filter((filing) => filing.panelId === panelId)
    .sort((a, b) => a.position - b.position)
    .map((filing) => filing.itemId);

const move = (panelId: string | null, order: string[], fromPanelIds?: string[]): CommandArgs => ({
  name: 'move_item_to_panel',
  payload: { ...envelope(BART), panelId, order, ...(fromPanelIds ? { fromPanelIds } : {}) },
});

describe('Panels', () => {
  describe('a filing shows the moment it is made, before the server has answered', () => {
    it.each([
      {
        situation: 'a move to a Panel takes the Item off the Panel it was on and puts it at the place in the order it carries',
        from: [[FALCON, BART], [ANNA, LISA]] as [string, string][],
        change: move(ANNA, [BART, LISA]),
        expected: { [FALCON]: [], [ANNA]: [BART, LISA] },
      },
      {
        situation: 'a move to the Inbox takes it off every Panel',
        from: [[FALCON, BART], [ANNA, BART]] as [string, string][],
        change: move(null, []),
        expected: { [FALCON]: [], [ANNA]: [] },
      },
      {
        situation: 'a move that names the Panel it leaves takes it off that one only',
        from: [[FALCON, BART], [ANNA, BART]] as [string, string][],
        change: move(FALCON, [BART], [ANNA]),
        expected: { [FALCON]: [BART], [ANNA]: [] },
      },
      {
        situation: 'an add leaves the Panels it is on alone',
        from: [[FALCON, BART]] as [string, string][],
        change: { name: 'add_item_to_panel', payload: { ...envelope(BART), panelId: ANNA, order: [BART] } } as CommandArgs,
        expected: { [FALCON]: [BART], [ANNA]: [BART] },
      },
      {
        situation: 'an add to a Panel it is on already is a reorder',
        from: [[FALCON, BART], [FALCON, LISA]] as [string, string][],
        change: { name: 'add_item_to_panel', payload: { ...envelope(BART), panelId: FALCON, order: [LISA, BART] } } as CommandArgs,
        expected: { [FALCON]: [LISA, BART], [ANNA]: [] },
      },
      {
        situation: 'a removal takes it off that Panel and no other',
        from: [[FALCON, BART], [ANNA, BART], [ANNA, LISA]] as [string, string][],
        change: { name: 'remove_item_from_panel', payload: { ...envelope(BART), panelId: ANNA } } as CommandArgs,
        expected: { [FALCON]: [BART], [ANNA]: [LISA] },
      },
    ])('$situation', ({ from, change, expected }) => {
      const copy = filedWorkspace([anItem(BART), anItem(LISA)], from);

      const drawn = drawnAhead(copy, change);

      for (const [panelId, order] of Object.entries(expected)) expect(orderOn(drawn, panelId)).toEqual(order);
      // The copy the server sent is as it was.
      expect(copy.filings).toHaveLength(from.length);
    });

    it.each([
      { situation: 'a move to the Inbox takes it out of every Item holding it, each counting one fewer', change: move(null, []), held: [], counts: [0, 1] },
      { situation: 'a move to a Panel leaves it inside them', change: move(FALCON, [BART]), held: [BART, BART], counts: [1, 2] },
      {
        situation: 'an add to another Panel leaves it inside them',
        change: { name: 'add_item_to_panel', payload: { ...envelope(BART), panelId: FALCON, order: [BART] } } as CommandArgs,
        held: [BART, BART],
        counts: [1, 2],
      },
    ])('$situation', ({ change, held, counts }) => {
      const copy = {
        ...filedWorkspace([anItem(BART), anItem(LISA, { childrenCount: 1 }), anItem(PARENT, { childrenCount: 2 })], [[ANNA, BART]]),
        children: [
          { parentId: LISA, childId: BART, position: 0 },
          { parentId: PARENT, childId: BART, position: 0 },
          { parentId: PARENT, childId: LISA, position: 1 },
        ],
      } as WorkspaceSnapshot;

      const drawn = drawnAhead(copy, change);

      expect(drawn.children!.filter((row) => row.parentId !== PARENT || row.childId !== LISA).map((row) => row.childId)).toEqual(held);
      expect([read(drawn, LISA)?.childrenCount, read(drawn, PARENT)?.childrenCount]).toEqual(counts);
    });

    it('settles an Item that belonged to no Workspace in the Workspace it is filed in', () => {
      const copy = filedWorkspace([anItem(BART, { workspaceDecided: false })], []);

      const drawn = drawnAhead(copy, move(FALCON, [BART]));

      expect(read(drawn, BART)).toMatchObject({ workspaceDecided: true, workspaceId: WORK });
    });

    it.each([
      { situation: 'another Workspace’s copy', copy: filedWorkspace([anItem(BART)], [], 'ws-home') },
      { situation: 'a copy that does not hold the Item', copy: filedWorkspace([anItem(LISA)], []) },
    ])('leaves $situation as it is for a move', ({ copy }) => {
      expect(drawnAhead(copy, move(FALCON, [BART]))).toBe(copy);
    });

    it('draws a second filing over the first, so it is built on the Panel as the first left it', () => {
      const copy = filedWorkspace([anItem(BART), anItem(LISA)], []);

      const drawn = drawnOver(copy, [
        move(FALCON, [BART]),
        { name: 'move_item_to_panel', payload: { ...envelope(LISA), panelId: FALCON, order: [LISA, BART] } },
      ]);

      expect(orderOn(drawn, FALCON)).toEqual([LISA, BART]);
    });

    it('keeps a finished Item the order leaves out where it was, as the server keeps one finished more than a day ago', () => {
      const OLD = '11111111-1111-7111-8111-000000000003';
      const copy = filedWorkspace(
        [anItem(BART), anItem(LISA), anItem(OLD, { completedAt: '2026-09-01T09:00:00.000Z' })],
        [[FALCON, OLD], [FALCON, LISA]],
      );

      const drawn = drawnAhead(copy, move(FALCON, [BART, LISA]));

      expect(drawn.filings.filter((filing) => filing.panelId === FALCON)).toEqual(
        expect.arrayContaining([
          { panelId: FALCON, itemId: OLD, position: 0 },
          { panelId: FALCON, itemId: BART, position: 0 },
          { panelId: FALCON, itemId: LISA, position: 1 },
        ]),
      );
      expect(drawn.filings.filter((filing) => filing.panelId === FALCON)).toHaveLength(3);
    });
  });
});

const TODAY = 'd-today';
const READING = 'd-reading';
const ADMIN = 'd-admin';

/** A Workspace with three Dashboards, a Panel and a Layout on each, and an Item filed on Reading's Panel. */
const withDashboards = (id = WORK): WorkspaceSnapshot =>
  ({
    workspace: { id, tenantId: 'tenant' },
    items: [anItem(BART)],
    dashboards: [TODAY, READING, ADMIN].map((dashboardId) => ({
      id: dashboardId,
      tenantId: 'tenant',
      workspaceId: id,
      name: dashboardId.slice(2),
    })),
    panels: [TODAY, READING, ADMIN].map((dashboardId) => ({ id: `p-${dashboardId}`, dashboardId, name: 'Panel 1' })),
    layouts: [TODAY, READING, ADMIN].map((dashboardId) => ({ id: `l-${dashboardId}`, dashboardId, rows: [] })),
    filings: [{ panelId: `p-${READING}`, itemId: BART, position: 0 }],
  }) as unknown as WorkspaceSnapshot;

const dashboardEnvelope = (workspaceId = WORK) => ({ commandId: 'c1', issuedAt: AT, workspaceId });
const names = (copy: WorkspaceSnapshot) => copy.dashboards.map((one) => one.name);
const added = (name: string, workspaceId = WORK): CommandArgs => ({
  name: 'add_dashboard',
  payload: { ...dashboardEnvelope(workspaceId), dashboardId: 'd-new', panelId: 'p-new', name },
});
const deleted = (dashboardId: string, workspaceId = WORK): CommandArgs => ({
  name: 'delete_dashboard',
  payload: { ...dashboardEnvelope(workspaceId), dashboardId },
});
const reordered = (dashboardId: string, dashboardIds: string[]): CommandArgs => ({
  name: 'reorder_dashboards',
  payload: { ...dashboardEnvelope(), dashboardId, dashboardIds },
});

describe('Dashboards', () => {
  describe('a Dashboard change shows the moment it is made, before the server has answered', () => {
    it('puts an added Dashboard at the end of the bar with the Panel it arrives with', () => {
      const copy = withDashboards();

      const drawn = drawnAhead(copy, added('Research'));

      expect(names(drawn)).toEqual(['today', 'reading', 'admin', 'Research']);
      expect(drawn.panels.filter((panel) => panel.dashboardId === 'd-new')).toEqual([
        expect.objectContaining({ id: 'p-new', name: 'Panel 1', kind: 'items', tenantId: 'tenant' }),
      ]);
      expect(drawn.dashboards[3]).toEqual({ id: 'd-new', tenantId: 'tenant', workspaceId: WORK, name: 'Research' });
      // The copy the server sent is as it was.
      expect(copy.dashboards).toHaveLength(3);
    });

    it('draws a Dashboard added twice once, as the server makes it once', () => {
      const drawn = drawnOver(withDashboards(), [added('Research'), added('Research')]);

      expect(names(drawn)).toEqual(['today', 'reading', 'admin', 'Research']);
      expect(drawn.panels.filter((panel) => panel.dashboardId === 'd-new')).toHaveLength(1);
    });

    it('shows the new name on a renamed Dashboard and no other', () => {
      const drawn = drawnAhead(withDashboards(), {
        name: 'rename_dashboard',
        payload: { ...dashboardEnvelope(), dashboardId: READING, name: 'Library' },
      });

      expect(names(drawn)).toEqual(['today', 'Library', 'admin']);
    });

    it('takes a deleted Dashboard off the bar with its Panels, its Layout and what was filed on them', () => {
      const drawn = drawnAhead(withDashboards(), deleted(READING));

      expect(names(drawn)).toEqual(['today', 'admin']);
      expect(drawn.panels.map((panel) => panel.dashboardId)).toEqual([TODAY, ADMIN]);
      expect(drawn.layouts.map((layout) => layout.dashboardId)).toEqual([TODAY, ADMIN]);
      expect(drawn.filings).toEqual([]);
    });

    it('leaves the other Dashboards’ boards as they were when one is deleted', () => {
      const copy = withDashboards();

      const drawn = drawnAhead(copy, deleted(READING));

      expect(drawn.panels.filter((panel) => panel.dashboardId === TODAY)).toEqual(
        copy.panels.filter((panel) => panel.dashboardId === TODAY),
      );
    });

    it('does not draw the last Dashboard deleted, which the server refuses', () => {
      const one = { ...withDashboards(), dashboards: [withDashboards().dashboards[0]!] } as WorkspaceSnapshot;

      expect(drawnAhead(one, deleted(TODAY))).toBe(one);
    });

    it('shows the order a reorder carries, and keeps a Dashboard it never named on the end', () => {
      const copy = withDashboards();

      expect(names(drawnAhead(copy, reordered(TODAY, [READING, TODAY, ADMIN])))).toEqual(['reading', 'today', 'admin']);
      // Added on another device since the order was drawn: kept, not taken off the bar.
      expect(names(drawnAhead(copy, reordered(ADMIN, [ADMIN, TODAY])))).toEqual(['admin', 'today', 'reading']);
    });

    it.each([
      { situation: 'an add', change: added('Research', 'ws-home') },
      { situation: 'a delete', change: deleted(READING, 'ws-home') },
    ])('leaves another Workspace’s copy as it is for $situation', ({ change }) => {
      const copy = withDashboards();

      expect(drawnAhead(copy, change)).toBe(copy);
    });
  });
});

const PANEL_A = 'p-a';
const PANEL_B = 'p-b';

/** Today holds Falcon (items) and Notes (text), arranged in one row each; Reading holds a Panel also called Falcon. */
const withPanels = (id = WORK): WorkspaceSnapshot => {
  const panel = (panelId: string, dashboardId: string, name: string, over: object = {}) => ({
    id: panelId,
    tenantId: 'tenant',
    dashboardId,
    name,
    kind: 'items',
    neverPropose: false,
    filter: null,
    sort: null,
    columns: null,
    ...over,
  });
  return {
    workspace: { id, tenantId: 'tenant' },
    items: [anItem(BART)],
    dashboards: [TODAY, READING].map((dashboardId) => ({ id: dashboardId, tenantId: 'tenant', workspaceId: id, name: dashboardId.slice(2) })),
    panels: [
      panel(PANEL_A, TODAY, 'Falcon'),
      panel(PANEL_B, TODAY, 'Notes'),
      panel('p-reading-falcon', READING, 'Falcon'),
    ],
    layouts: [
      {
        id: 'l-today',
        tenantId: 'tenant',
        dashboardId: TODAY,
        rows: [
          { height: null, cells: [{ panelId: PANEL_A, span: 12 }] },
          { height: null, cells: [{ panelId: PANEL_B, span: 12 }] },
        ],
      },
    ],
    filings: [{ panelId: PANEL_A, itemId: BART, position: 0 }],
  } as unknown as WorkspaceSnapshot;
};

const panelEnvelope = (workspaceId = WORK) => ({ commandId: 'c1', issuedAt: AT, workspaceId });
const panelOf = (copy: WorkspaceSnapshot, id: string) => copy.panels.find((one) => one.id === id);
const panelNames = (copy: WorkspaceSnapshot, dashboardId: string) =>
  copy.panels.filter((one) => one.dashboardId === dashboardId).map((one) => one.name);
const panelAdded = (name: string, kind: 'items' | 'filter' = 'items', workspaceId = WORK): CommandArgs => ({
  name: 'add_panel',
  payload: { ...panelEnvelope(workspaceId), dashboardId: TODAY, panelId: 'p-new', name, kind },
});

describe('Panels', () => {
  describe('a Panel change shows the moment it is made, before the server has answered', () => {
    it('puts an added Panel on its Dashboard, not yet placed in the Layout', () => {
      const copy = withPanels();

      const drawn = drawnAhead(copy, panelAdded('Waiting on'));

      expect(panelNames(drawn, TODAY)).toEqual(['Falcon', 'Notes', 'Waiting on']);
      expect(panelOf(drawn, 'p-new')).toMatchObject({ kind: 'items', filter: null });
      // The Layout is as the server sent it: the board draws a Panel it has never heard of at the foot.
      expect(drawn.layouts).toBe(copy.layouts);
      expect(copy.panels).toHaveLength(3);
    });

    it.each([
      { situation: 'a Filter that has nothing chosen yet', kind: 'filter' as const, filter: { sets: [], groupBy: 'none' } },
    ])('draws an added Panel of $situation as the kind it was made as', ({ kind, filter }) => {
      const drawn = drawnAhead(withPanels(), panelAdded('Kept', kind));

      expect(panelOf(drawn, 'p-new')).toMatchObject({ kind, filter });
    });

    it('draws a Panel added twice once', () => {
      const drawn = drawnOver(withPanels(), [panelAdded('Waiting on'), panelAdded('Waiting on')]);

      expect(panelNames(drawn, TODAY)).toEqual(['Falcon', 'Notes', 'Waiting on']);
    });

    it('puts a Section at the foot of the Layout the Dashboard has', () => {
      const rows = [
        { height: null, cells: [{ panelId: PANEL_A, span: 12 }] },
        { height: null, cells: [{ panelId: PANEL_B, span: 12 }] },
        { height: null, title: 'This week', cells: [] },
      ];

      const drawn = drawnAhead(withPanels(), {
        name: 'save_layout',
        payload: { ...panelEnvelope(), dashboardId: TODAY, layoutId: 'l-other', carriesSections: true, rows },
      });

      expect(drawn.layouts).toEqual([expect.objectContaining({ id: 'l-today', dashboardId: TODAY, rows })]);
    });

    it('makes the Layout of a Dashboard that had none, under the id the save names', () => {
      const rows = [{ height: null, cells: [{ panelId: 'p-reading-falcon', span: 12 }] }];

      const drawn = drawnAhead(withPanels(), {
        name: 'save_layout',
        payload: { ...panelEnvelope(), dashboardId: READING, layoutId: 'l-new', carriesSections: true, rows },
      });

      expect(drawn.layouts.map((layout) => layout.id)).toEqual(['l-today', 'l-new']);
      expect(drawn.layouts[1]).toMatchObject({ dashboardId: READING, tenantId: 'tenant', rows });
    });

    it('shows the settings the form changed and no others', () => {
      const drawn = drawnAhead(withPanels(), {
        name: 'set_panel_settings',
        payload: { ...panelEnvelope(), panelId: PANEL_B, name: 'Waiting on', columns: 'narrow' },
      });

      expect(panelOf(drawn, PANEL_B)).toMatchObject({ name: 'Waiting on', columns: 'narrow', neverPropose: false });
      expect(panelOf(drawn, PANEL_A)).toMatchObject({ name: 'Falcon', columns: null });
    });

    it('shows Never propose and the columns a Panel of items was given, and one set back to a single list', () => {
      const set = drawnAhead(withPanels(), {
        name: 'set_panel_settings',
        payload: { ...panelEnvelope(), panelId: PANEL_A, neverPropose: true, columns: 'wide' },
      });
      const back = drawnAhead(set, {
        name: 'set_panel_settings',
        payload: { ...panelEnvelope(), panelId: PANEL_A, columns: null },
      });

      expect(panelOf(set, PANEL_A)).toMatchObject({ neverPropose: true, columns: 'wide' });
      expect(panelOf(back, PANEL_A)).toMatchObject({ neverPropose: true, columns: null });
    });

    it('draws a Panel as a board the moment it is switched, and as a list once switched back ("Board view: a Panel can only be a list", issue 1896)', () => {
      const board = drawnAhead(withPanels(), { name: 'set_panel_settings', payload: { ...panelEnvelope(), panelId: PANEL_A, view: 'board' } });
      const list = drawnAhead(board, { name: 'set_panel_settings', payload: { ...panelEnvelope(), panelId: PANEL_A, view: 'list' } });

      expect(panelOf(board, PANEL_A)).toMatchObject({ view: 'board' });
      expect(panelOf(list, PANEL_A)).toMatchObject({ view: 'list' });
      expect(panelOf(board, PANEL_B)?.view).toBeUndefined();
    });

    it('draws every card of a whiteboard at its new card size the moment it is set, and moves none ("Whiteboard cards: long titles are cut off at a fixed 220 px…", issue 2302)', () => {
      const held = withPanels();
      const cards = [{ id: 'card-1', panelId: PANEL_A, itemId: 'item-1', boxId: null, x: 40, y: 60 }];
      const board = { ...held, whiteboards: { layouts: [], boxes: [], lineKinds: [], links: [], lines: [], linkEnds: [], cards } };

      const wide = drawnAhead(board, { name: 'set_panel_settings', payload: { ...panelEnvelope(), panelId: PANEL_A, cardSize: 'wide' } });
      const back = drawnAhead(wide, { name: 'set_panel_settings', payload: { ...panelEnvelope(), panelId: PANEL_A, cardSize: 'standard' } });

      expect(cardWidthFor(panelOf(wide, PANEL_A)?.cardSize)).toBe(CARD_WIDTHS.wide);
      expect(cardWidthFor(panelOf(back, PANEL_A)?.cardSize)).toBe(CARD_WIDTHS.standard);
      expect(cardWidthFor(panelOf(wide, PANEL_B)?.cardSize)).toBe(CARD_WIDTHS.standard);
      expect(wide.whiteboards?.cards).toEqual(cards);
    });

    it('draws the grouping the moment it is chosen, one at a time, with the older switch agreeing with it ("Reading digest: a Panel can\'t show which day its Items came in…", issue 2444)', () => {
      const date = drawnAhead(withPanels(), { name: 'set_panel_settings', payload: { ...panelEnvelope(), panelId: PANEL_A, groupedBy: 'date' } });
      const category = drawnAhead(date, { name: 'set_panel_settings', payload: { ...panelEnvelope(), panelId: PANEL_A, groupedBy: 'category' } });
      const none = drawnAhead(category, { name: 'set_panel_settings', payload: { ...panelEnvelope(), panelId: PANEL_A, groupedBy: 'none' } });

      expect(panelOf(date, PANEL_A)).toMatchObject({ groupedBy: 'date', showCategories: false });
      expect(panelOf(category, PANEL_A)).toMatchObject({ groupedBy: 'category', showCategories: true });
      expect(panelOf(none, PANEL_A)).toMatchObject({ groupedBy: 'none', showCategories: false });
      expect(panelOf(date, PANEL_B)?.groupedBy).toBeUndefined();
    });

    it('draws the older switch alone as category or none, replacing a grouping by date', () => {
      const date = drawnAhead(withPanels(), { name: 'set_panel_settings', payload: { ...panelEnvelope(), panelId: PANEL_A, groupedBy: 'date' } });
      const on = drawnAhead(date, { name: 'set_panel_settings', payload: { ...panelEnvelope(), panelId: PANEL_A, showCategories: true } });
      const off = drawnAhead(on, { name: 'set_panel_settings', payload: { ...panelEnvelope(), panelId: PANEL_A, showCategories: false } });

      expect(panelOf(on, PANEL_A)).toMatchObject({ groupedBy: 'category', showCategories: true });
      expect(panelOf(off, PANEL_A)).toMatchObject({ groupedBy: 'none', showCategories: false });
    });

    it('draws where New section goes the moment it is set ("Description notebook: today\u2019s notes need a heading typed by hand", issue 1959)', () => {
      const drawn = drawnAhead(withPanels(), { name: 'set_panel_settings', payload: { ...panelEnvelope(), panelId: PANEL_A, newSectionsAt: 'top' } });

      expect(panelOf(drawn, PANEL_A)).toMatchObject({ newSectionsAt: 'top' });
      expect(panelOf(drawn, PANEL_B)?.newSectionsAt).toBeUndefined();
    });

    it('shows the conditions and the grouping a Filter was given', () => {
      const sets = [[[{ field: 'priority', values: ['high'] }]]];

      const drawn = drawnAhead(withPanels(), {
        name: 'set_panel_filter',
        payload: { ...panelEnvelope(), panelId: PANEL_A, sets, groupBy: 'dashboard' },
      } as CommandArgs);

      expect(panelOf(drawn, PANEL_A)?.filter).toEqual({ sets, groupBy: 'dashboard' });
    });

    it('shows the sort a Panel was given, and Manual when it is set back', () => {
      const sort = [{ field: 'title' as const, direction: 'asc' as const }];
      const sorted = drawnAhead(withPanels(), { name: 'set_panel_sort', payload: { ...panelEnvelope(), panelId: PANEL_A, sort } });
      const manual = drawnAhead(sorted, { name: 'set_panel_sort', payload: { ...panelEnvelope(), panelId: PANEL_A, sort: null } });

      expect(panelOf(sorted, PANEL_A)?.sort).toEqual(sort);
      expect(panelOf(manual, PANEL_A)?.sort).toBeNull();
    });

    it('shows the colour a Panel was given, and none when it is set back, on that Panel alone', () => {
      const coloured = drawnAhead(withPanels(), { name: 'set_panel_colour', payload: { ...panelEnvelope(), panelId: PANEL_A, colour: 'rose' } });
      const cleared = drawnAhead(coloured, { name: 'set_panel_colour', payload: { ...panelEnvelope(), panelId: PANEL_A, colour: null } });

      expect(panelOf(coloured, PANEL_A)?.colour).toBe('rose');
      expect(panelOf(coloured, PANEL_B)?.colour ?? null).toBeNull();
      expect(panelOf(cleared, PANEL_A)?.colour).toBeNull();
    });

    it('takes a deleted Panel off the board with what was filed on it', () => {
      const copy = withPanels();

      const drawn = drawnAhead(copy, { name: 'delete_panel', payload: { ...panelEnvelope(), panelId: PANEL_A } });

      expect(panelNames(drawn, TODAY)).toEqual(['Notes']);
      expect(drawn.filings).toEqual([]);
      expect(copy.panels).toHaveLength(3);
    });

    it('moves a Panel off its Dashboard and onto the other', () => {
      const drawn = drawnAhead(withPanels(), {
        name: 'move_panel_to_dashboard',
        payload: { ...panelEnvelope(), panelId: PANEL_B, dashboardId: READING },
      });

      expect(panelNames(drawn, TODAY)).toEqual(['Falcon']);
      expect(panelNames(drawn, READING).sort()).toEqual(['Falcon', 'Notes']);
    });

    it.each([
      { situation: 'an add', change: panelAdded('Waiting on', 'items', 'ws-home') },
      { situation: 'a delete', change: { name: 'delete_panel', payload: { ...panelEnvelope('ws-home'), panelId: PANEL_A } } as CommandArgs },
      {
        situation: 'a setting',
        change: { name: 'set_panel_settings', payload: { ...panelEnvelope('ws-home'), panelId: PANEL_A, name: 'X' } } as CommandArgs,
      },
    ])('leaves another Workspace’s copy as it is for $situation', ({ change }) => {
      const copy = withPanels();

      expect(drawnAhead(copy, change)).toBe(copy);
    });
  });

  describe('what the server decides is drawn as predicted, then as the server says', () => {
    it('keeps a moved Panel’s own name where the other Dashboard holds one of that name, until the read brings the server’s rename', async () => {
      const queue = createChangeQueue({ send: async () => ({ ok: true, applied: true }) });
      const move: CommandArgs = {
        name: 'move_panel_to_dashboard',
        payload: { ...panelEnvelope(), panelId: PANEL_A, dashboardId: READING },
      };

      const answered = queue.enqueue(move);
      await answered;
      expect(panelNames(queue.drawnOver(withPanels()), READING)).toEqual(['Falcon', 'Falcon']);

      // The read after the answer, in which the server has renamed it.
      const read = withPanels();
      read.panels = read.panels.map((one) => (one.id === PANEL_A ? { ...one, dashboardId: READING, name: 'Falcon (2)' } : one));
      queue.readLanded(WORK, queue.readStarted());

      expect(panelNames(queue.drawnOver(read), READING)).toEqual(['Falcon (2)', 'Falcon']);
    });
  });
});

describe('Workspace management', () => {
  describe('a Workspace change shows the moment it is made, before the server has answered', () => {
    const THEMES = WORKSPACE_THEMES;
    const aWorkspace = (id: string, name: string, color: string): Workspace =>
      ({ id, tenantId: 'tenant', name, color, bar: '#000001', ground: '#000002', header: '#000003' }) as Workspace;
    const listed = (): WorkspaceList => ({
      workspaces: [aWorkspace('ws-work', 'Work', THEMES[0].tint), aWorkspace('ws-home', 'Home', THEMES[1].tint), aWorkspace('ws-acme', 'Acme', THEMES[2].tint)],
    });
    const envelope = (workspaceId: string) => ({ commandId: 'c1', issuedAt: AT, workspaceId });
    const shown = (list: WorkspaceList) => list.workspaces.map((one) => one.name);

    it('shows the new name on a renamed Workspace and no other', () => {
      const copy = listed();

      const drawn = listDrawnOver(copy, [{ name: 'rename_workspace', payload: { ...envelope('ws-home'), name: 'Family' } }]);

      expect(shown(drawn)).toEqual(['Work', 'Family', 'Acme']);
      // The list the server sent is as it was.
      expect(shown(copy)).toEqual(['Work', 'Home', 'Acme']);
    });

    it('shows the palette’s colours on a recoloured Workspace', () => {
      const drawn = listDrawnOver(listed(), [
        { name: 'set_workspace_theme', payload: { ...envelope('ws-home'), color: THEMES[3].tint, bar: '#111111', ground: '#222222', header: '#333333' } },
      ]);

      // The tint alone is what the server stores; the other three are the palette's.
      expect(drawn.workspaces[1]).toMatchObject({ color: THEMES[3].tint, bar: THEMES[3].bar, ground: THEMES[3].ground, header: THEMES[3].header });
      expect(drawn.workspaces[0]!.color).toBe(THEMES[0].tint);
    });

    it('draws no colour the palette does not have, since the server refuses it', () => {
      const copy = listed();

      const drawn = listDrawnOver(copy, [
        { name: 'set_workspace_theme', payload: { ...envelope('ws-home'), color: '#123456', bar: '#111111', ground: '#222222', header: '#333333' } },
      ]);

      expect(drawn).toEqual(copy);
    });

    it('takes a deleted Workspace out of the list', () => {
      const drawn = listDrawnOver(listed(), [{ name: 'delete_workspace', payload: envelope('ws-home') }]);

      expect(shown(drawn)).toEqual(['Work', 'Acme']);
    });

    it('shows the order a reorder carries, with one it never named kept on the end', () => {
      const drawn = listDrawnOver(listed(), [
        { name: 'reorder_workspaces', payload: { ...envelope('ws-acme'), workspaceIds: ['ws-acme', 'ws-work'] } },
      ]);

      expect(shown(drawn)).toEqual(['Acme', 'Work', 'Home']);
    });

    it('builds each change on the one before it', () => {
      const drawn = listDrawnOver(listed(), [
        { name: 'rename_workspace', payload: { ...envelope('ws-home'), name: 'Family' } },
        { name: 'reorder_workspaces', payload: { ...envelope('ws-home'), workspaceIds: ['ws-home', 'ws-work', 'ws-acme'] } },
        { name: 'delete_workspace', payload: envelope('ws-acme') },
      ]);

      expect(shown(drawn)).toEqual(['Family', 'Work']);
    });

    describe('a new Workspace is drawn whole from what the tab made', () => {
      const made = (workspaceId: string, name = 'Bookkeeping'): CommandArgs => ({
        name: 'create_workspace',
        payload: { ...envelope(workspaceId), name, panelId: 'p-first' },
      });

      it('puts it at the end of the list in the first colour no other wears, with the palette’s other three', () => {
        const copy = listed();

        const drawn = listDrawnOver(copy, [made('ws-new')]);

        expect(shown(drawn)).toEqual(['Work', 'Home', 'Acme', 'Bookkeeping']);
        expect(drawn.workspaces[3]).toMatchObject({
          id: 'ws-new',
          color: THEMES[3].tint,
          bar: THEMES[3].bar,
          ground: THEMES[3].ground,
          header: THEMES[3].header,
        });
        expect(copy.workspaces).toHaveLength(3);
      });

      it('gives two Workspaces added in a row a colour each', () => {
        const drawn = listDrawnOver(listed(), [made('ws-new'), made('ws-newer', 'Reading')]);

        expect(drawn.workspaces.slice(3).map((one) => one.color)).toEqual([THEMES[3].tint, THEMES[4].tint]);
      });

      it('draws the first Workspace of an account on an empty list', () => {
        const drawn = listDrawnOver({ workspaces: [] }, [made('ws-new')]);

        expect(drawn.workspaces).toEqual([expect.objectContaining({ id: 'ws-new', name: 'Bookkeeping', color: THEMES[0].tint })]);
      });

      it('draws a Workspace the list holds already once, as it is held', () => {
        const copy = listed();

        expect(listDrawnOver(copy, [made('ws-home', 'Elsewhere')])).toEqual(copy);
      });

      it('holds its first Dashboard, named as the server names it, and that Dashboard’s Panel', () => {
        const drawn = noSnapshotYet(made('ws-new'));

        expect(drawn.dashboards).toEqual([expect.objectContaining({ id: 'ws-new-dashboard-1', workspaceId: 'ws-new', name: 'Dashboard 1' })]);
        expect(drawn.panels).toEqual([
          expect.objectContaining({ id: 'p-first', dashboardId: 'ws-new-dashboard-1', name: 'Panel 1', kind: 'items' }),
        ]);
      });

      it('leaves a Workspace the server has sent alone, so a Dashboard deleted since does not come back', () => {
        const copy = withDashboards('ws-new');

        expect(drawnAhead(copy, made('ws-new'))).toBe(copy);
      });

      it('leaves another Workspace’s copy alone', () => {
        const copy = { ...noSnapshotYet(made('ws-other')), dashboards: [], panels: [] };

        expect(drawnAhead(copy, made('ws-new'))).toBe(copy);
      });
    });
    it('draws nothing over a Workspace’s own copy', () => {
      const copy = withDashboards();

      expect(drawnAhead(copy, { name: 'rename_workspace', payload: { ...envelope('ws-work'), name: 'Family' } })).toBe(copy);
    });
  });
});


describe('Capture', () => {
  describe('a capture shows in the Inbox the moment it is made, before the server has it', () => {
    const captured = (over: Record<string, unknown> = {}): CommandArgs =>
      ({
        name: 'capture_item',
        payload: { ...envelope(BART), commandId: 'c-capture', message: 'call bart', ...over },
      }) as CommandArgs;
    const inWork = (items: Item[] = []) =>
      ({ workspace: { id: 'ws-work', tenantId: 'tenant' }, items, filings: [], panels: [] }) as unknown as WorkspaceSnapshot;
    const inTheInbox = (copy: WorkspaceSnapshot) => itemsInTheInbox(copy.items, []).map((item) => item.id);

    it.each([
      { situation: 'captured to this Workspace', over: {}, shown: [BART] },
      { situation: 'captured to Any workspace, from another Workspace', over: { workspaceId: 'ws-home', workspaceDecided: false }, shown: [BART] },
      { situation: 'captured to another Workspace', over: { workspaceId: 'ws-home' }, shown: [] },
    ])('$situation', ({ over, shown }) => {
      expect(inTheInbox(drawnAhead(inWork(), captured(over)))).toEqual(shown);
    });

    it('draws it once when the read already holds the row, as the server has it', () => {
      const held = anItem(BART, { title: 'Call Bart.' });

      const drawn = drawnAhead(inWork([held]), captured());

      expect(drawn.items).toEqual([held]);
    });

    it('draws it after the Items the Workspace already holds, as the server orders them', () => {
      expect(drawnAhead(inWork([anItem(LISA)]), captured()).items.map((item) => item.id)).toEqual([LISA, BART]);
    });

    it('names it as the server does, with the priority and due date the strip chose, and what the server decides left for the next read', () => {
      const copy = inWork();

      const drawn = read(drawnAhead(copy, captured({ message: '**call bart**\nabout the quote', priority: 'high', dueDate: '2026-10-23' })), BART)!;

      expect(drawn).toMatchObject({
        // Its words on one line for the title, and the note itself as the description.
        title: 'call bart about the quote',
        description: '**call bart**\nabout the quote',
        priority: 'high',
        dueDate: '2026-10-23',
        createdAt: AT,
        completedAt: null,
        readings: null,
        proposedPanelId: null,
      });
      expect(copy.items).toEqual([]);
    });

    it('takes the title a front door gave the note, with the note as the description', () => {
      const drawn = read(drawnAhead(inWork(), captured({ title: 'Quote for Bart' })), BART)!;

      expect(drawn).toMatchObject({ title: 'Quote for Bart', description: 'call bart' });
    });

    describe('a note that follows an email is drawn following it (issue 2075)', () => {
      const email = { sourceAccountId: 'src-gmail', conversationId: 't-lawn', link: 'https://mail.google.com/mail/#all/t-lawn', byYou: true, person: 'Bart', at: '2026-10-20T08:00:00.000Z', excerpt: 'Can you start in March?' };
      const withMailbox = () =>
        ({ ...inWork(), mailboxes: [{ sourceAccountId: 'src-gmail', connectorId: 'gmail', name: 'Anna' }], conversations: [], followUpDays: 3, replyDays: 1 }) as unknown as WorkspaceSnapshot;

      it('waiting for the reply, due the follow-up delay on, for an email you wrote', () => {
        const drawn = drawnAhead(withMailbox(), captured({ follows: email }));

        expect(drawn.conversations).toEqual([expect.objectContaining({ itemId: BART, source: 'gmail', lastBy: 'you', withWhom: 'Bart' })]);
        expect([read(drawn, BART)?.waitingSince, read(drawn, BART)?.dueDate]).toEqual([AT, '2026-10-23']);
      });

      it('To do, due the reply delay on, for one received', () => {
        const drawn = drawnAhead(withMailbox(), captured({ follows: { ...email, byYou: false, person: 'Sofie Maes' } }));

        expect([itemStatus(read(drawn, BART)!), read(drawn, BART)?.waitingSince, read(drawn, BART)?.dueDate]).toEqual(['to_do', null, '2026-10-21']);
      });

      it('keeping the due date the strip chose', () => {
        const drawn = drawnAhead(withMailbox(), captured({ follows: email, dueDate: '2026-11-02' }));

        expect(read(drawn, BART)?.dueDate).toBe('2026-11-02');
        expect(read(drawn, BART)?.waitingSince).toBe(AT);
      });

      it('not in a Workspace whose mailboxes lack the one picked', () => {
        const other = { ...withMailbox(), mailboxes: [{ sourceAccountId: 'src-other', connectorId: 'gmail', name: 'Other' }] } as unknown as WorkspaceSnapshot;

        const drawn = drawnAhead(other, captured({ follows: email }));

        expect(drawn.conversations).toEqual([]);
        expect(read(drawn, BART)?.waitingSince).toBeNull();
      });

      it('not at all where the read already holds the Item', () => {
        const copy = { ...withMailbox(), items: [anItem(BART)] } as unknown as WorkspaceSnapshot;

        expect(drawnAhead(copy, captured({ follows: email })).conversations).toEqual([]);
      });
    });

    it('draws a whole Item, one the Inbox and the form can read like any other', () => {
      const drawn = read(drawnAhead(inWork(), captured()), BART);

      expect(itemSchema.safeParse(drawn).success).toBe(true);
    });
  });
});

describe('Triage', () => {
  describe('a pair said not to be a duplicate shows as settled the moment it is said, before the server has answered', () => {
    const MAGGIE = '11111111-1111-7111-8111-000000000003';
    const settled = (itemId: string, otherItemId: string, settledOrNot = true): CommandArgs =>
      ({ name: 'set_duplicate_settled', payload: { ...envelope(itemId), otherItemId, settled: settledOrNot } }) as CommandArgs;
    const flaggedPairs = (pairs: { itemId: string; otherItemId: string }[], items = [BART, LISA, MAGGIE]) =>
      ({
        workspace: { id: 'ws-work' },
        items: items.map((id) => anItem(id)),
        filings: [],
        panels: [],
        duplicates: pairs,
      }) as unknown as WorkspaceSnapshot;
    const marked = (copy: WorkspaceSnapshot) => [...itemsThatMayBeDuplicates(copy.items, [], copy.duplicates)].sort();

    it.each([
      { situation: 'said from the first note of the pair', change: settled(BART, LISA) },
      { situation: 'said from the second note of the pair', change: settled(LISA, BART) },
    ])('clears both notes’ marks when $situation', ({ change }) => {
      const copy = flaggedPairs([{ itemId: BART, otherItemId: LISA }]);

      const drawn = drawnAhead(copy, change);

      expect(marked(drawn)).toEqual([]);
      // The copy the server sent is as it was.
      expect(marked(copy)).toEqual([BART, LISA]);
    });

    it('clears both pairs of a note flagged against two others, and no pair it was not said of', () => {
      const copy = flaggedPairs([
        { itemId: BART, otherItemId: LISA },
        { itemId: BART, otherItemId: MAGGIE },
      ]);

      expect(marked(drawnAhead(copy, settled(BART, LISA)))).toEqual([BART, MAGGIE]);
      expect(marked(drawnOver(copy, [settled(BART, LISA), settled(BART, MAGGIE)]))).toEqual([]);
    });

    it('brings the pair back when the settling is taken back', () => {
      const drawn = drawnAhead(flaggedPairs([]), settled(LISA, BART, false));

      expect(marked(drawn)).toEqual([BART, LISA]);
    });

    it('draws a pair taken back once when the read already holds it, whichever way round', () => {
      const copy = flaggedPairs([{ itemId: BART, otherItemId: LISA }]);

      expect(drawnAhead(copy, settled(LISA, BART, false)).duplicates).toHaveLength(1);
    });

    it('does not bring a pair back whose other note has left the Workspace since', () => {
      const copy = flaggedPairs([], [BART]);

      expect(drawnAhead(copy, settled(BART, LISA, false)).duplicates).toEqual([]);
    });

    it('draws nothing in another Workspace', () => {
      const copy = flaggedPairs([{ itemId: BART, otherItemId: LISA }]);
      const change = { name: 'set_duplicate_settled', payload: { ...envelope(BART), workspaceId: 'ws-home', otherItemId: LISA, settled: true } } as CommandArgs;

      expect(drawnAhead(copy, change)).toBe(copy);
    });
  });
});

describe('Item editing', () => {
  describe('an attachment shows the moment it is uploaded or removed, before a read holds it', () => {
    const SCAN = '11111111-1111-7111-8111-0000000000a1';
    const NOTE = '11111111-1111-7111-8111-0000000000a2';
    const uploaded = (over: Record<string, unknown> = {}): Drawn => ({
      name: 'add_attachment',
      payload: { ...envelope(BART), attachmentId: SCAN, filename: 'scan.pdf', size: 5, contentType: 'application/pdf', ...over },
    });
    const removed = (attachmentId: string, over: Record<string, unknown> = {}): CommandArgs =>
      ({ name: 'remove_attachment', payload: { ...envelope(BART), attachmentId, ...over } }) as CommandArgs;
    const held = (id: string, filename: string): Attachment => ({
      id,
      tenantId: 'tenant',
      itemId: BART,
      filename,
      size: 5,
      contentType: 'application/pdf',
      createdAt: AT,
    });
    const inWork = (attachments: Attachment[] = [], items = [anItem(BART)]) =>
      ({ workspace: { id: 'ws-work', tenantId: 'tenant' }, items, filings: [], panels: [], attachments }) as unknown as WorkspaceSnapshot;

    it('draws an uploaded file as the chip the server reads back: its id, its Item, its name, size and type', () => {
      const drawn = drawnAhead(inWork(), uploaded());

      expect(drawn.attachments).toEqual([held(SCAN, 'scan.pdf')]);
      expect(attachmentSchema.safeParse(drawn.attachments[0]).success).toBe(true);
    });

    it('draws it after the files the Item already holds, and once when the read already holds it', () => {
      const earlier = held(NOTE, 'note.pdf');

      expect(drawnAhead(inWork([earlier]), uploaded()).attachments.map((one) => one.id)).toEqual([NOTE, SCAN]);
      const holding = inWork([held(SCAN, 'scan.pdf')]);
      expect(drawnAhead(holding, uploaded())).toBe(holding);
    });

    it.each([
      { situation: 'another Workspace', copy: { ...inWork(), workspace: { id: 'ws-home', tenantId: 'tenant' } } as unknown as WorkspaceSnapshot },
      { situation: 'a Workspace that no longer holds the Item', copy: inWork([], []) },
    ])('draws nothing in $situation', ({ copy }) => {
      expect(drawnAhead(copy, uploaded())).toBe(copy);
    });

    it('takes a removed file away and no other, and leaves the copy the server sent as it was', () => {
      const copy = inWork([held(SCAN, 'scan.pdf'), held(NOTE, 'note.pdf')]);

      const drawn = drawnAhead(copy, removed(SCAN));

      expect(drawn.attachments.map((one) => one.id)).toEqual([NOTE]);
      expect(copy.attachments).toHaveLength(2);
    });

    it('draws nothing of a removal in another Workspace', () => {
      const copy = inWork([held(SCAN, 'scan.pdf')]);

      expect(drawnAhead(copy, removed(SCAN, { workspaceId: 'ws-home' })).attachments).toEqual(copy.attachments);
    });

    it('draws a removal over an upload made before it, so a file added and taken away is not there', () => {
      expect(drawnOver(inWork(), [uploaded(), removed(SCAN)]).attachments).toEqual([]);
    });
  });

  describe('a thumbnail picked, stopped or taken away with its file shows the moment it is, before the server has answered', () => {
    const SCAN = '11111111-1111-7111-8111-0000000000a1';
    const NOTE = '11111111-1111-7111-8111-0000000000a2';
    const thumbnail = (attachmentId: string | null, over: Record<string, unknown> = {}): Drawn => ({
      name: 'set_thumbnail',
      payload: { ...envelope(BART), attachmentId, ...over },
    });
    const withThumbnail = (id: string | null) => workspace([anItem(BART, { thumbnailAttachmentId: id })]);
    const thumbnailOf = (copy: WorkspaceSnapshot) => read(copy, BART)?.thumbnailAttachmentId;

    it('moves the tag to the picture picked, replacing the one before, and to none on Stop using', () => {
      const first = drawnOver(withThumbnail(null), [thumbnail(SCAN)]);
      const second = drawnOver(first, [thumbnail(NOTE)]);
      const stopped = drawnOver(second, [thumbnail(null)]);

      expect([thumbnailOf(first), thumbnailOf(second), thumbnailOf(stopped)]).toEqual([SCAN, NOTE, null]);
    });

    it('draws nothing for an Item the Workspace does not hold, and leaves the copy it was given as it was', () => {
      const copy = withThumbnail(null);

      expect(drawnAhead(copy, thumbnail(SCAN, { itemId: LISA }))).toEqual(copy);
      drawnAhead(copy, thumbnail(SCAN));
      expect(thumbnailOf(copy)).toBeNull();
    });

    it('takes the thumbnail away with the file that was it, and keeps it when another file is removed', () => {
      const removal = (attachmentId: string): CommandArgs =>
        ({ name: 'remove_attachment', payload: { ...envelope(BART), attachmentId } }) as CommandArgs;
      const copy = { ...withThumbnail(SCAN), workspace: { id: 'ws-work', tenantId: 'tenant' }, attachments: [] } as unknown as WorkspaceSnapshot;

      expect(thumbnailOf(drawnAhead(copy, removal(SCAN)))).toBeNull();
      expect(thumbnailOf(drawnAhead(copy, removal(NOTE)))).toBe(SCAN);
    });

    it('is kept drawn once answered, until a read covers it', () => {
      expect(DRAWN_AHEAD.has('set_thumbnail')).toBe(true);
    });
  });
});

describe('Agents', () => {
  describe('ending a Claude run shows the chip gone the moment it is chosen, and its Undo shows it back', () => {
    const RUN = '11111111-1111-7111-8111-0000000000b1';
    const OTHER_RUN = '11111111-1111-7111-8111-0000000000b2';
    const aRun = (id: string, itemId: string) => ({ id, itemId, stage: 'ready' }) as unknown as AgentRun;
    const withRuns = (...runs: AgentRun[]) =>
      ({ workspace: { id: 'ws-work' }, items: [anItem(BART), anItem(LISA)], filings: [], panels: [], agentRuns: runs }) as unknown as WorkspaceSnapshot;
    const end = (itemId: string, runId?: string): CommandArgs => ({ name: 'end_claude_run', payload: { ...envelope(itemId), ...(runId && { runId }) } });
    const undo = (itemId: string, runId: string): CommandArgs => ({ name: 'end_claude_run', payload: { ...envelope(itemId), runId, reopen: true } });

    it('takes that Item’s run off its row and leaves the other Item’s, and the copy the server sent', () => {
      const copy = withRuns(aRun(RUN, BART), aRun(OTHER_RUN, LISA));

      const drawn = drawnAhead(copy, end(BART, RUN));

      expect(drawn.agentRuns.map((run) => run.id)).toEqual([OTHER_RUN]);
      expect(copy.agentRuns).toHaveLength(2);
      expect(read(drawn, BART)).toEqual(read(copy, BART));
    });

    it('is kept drawn after its answer, until a read covers it', () => {
      expect(DRAWN_AHEAD.has('end_claude_run')).toBe(true);
    });

    it('draws the run back when its Undo comes while the end is still drawn', () => {
      forgetEndedRuns();
      rememberEnded(aRun(RUN, BART));
      const copy = withRuns(aRun(RUN, BART));

      expect(drawnOver(copy, [end(BART, RUN), undo(BART, RUN)]).agentRuns.map((run) => run.id)).toEqual([RUN]);
    });

    it('draws the run back at once when its Undo comes after the end was answered and its read landed', () => {
      forgetEndedRuns();
      const ran = aRun(RUN, BART);
      rememberEnded(ran);
      const afterTheRead = withRuns();

      expect(drawnAhead(afterTheRead, undo(BART, RUN)).agentRuns.map((run) => run.id)).toEqual([RUN]);
      forgetEndedRuns();
    });

    it.each([
      { situation: 'an Item with no run', change: end(LISA, undefined) },
      { situation: 'an Undo of a run this tab never ended, which waits for the next read', change: undo(BART, RUN) },
    ])('leaves the copy as it is for $situation', ({ change }) => {
      const copy = withRuns();

      expect(drawnAhead(copy, change)).toBe(copy);
    });
  });
});

describe('Panels', () => {
  describe('a put-inside is drawn at once and leaves when answered', () => {
    const PARENT = '11111111-1111-7111-8111-0000000000a1';
    const OLD_PARENT = '11111111-1111-7111-8111-0000000000a2';
    const SCENES = '11111111-1111-7111-8111-0000000000b1';
    const put = (childIds: string[], order: string[], leaves: { itemId: string; parentId?: string; panelId?: string }[]): CommandArgs =>
      ({
        name: 'put_inside',
        payload: { commandId: 'c1', issuedAt: AT, workspaceId: 'ws-work', parentId: PARENT, childIds, order, leaves },
      }) as CommandArgs;
    const held = (copy: WorkspaceSnapshot, parentId: string) =>
      (copy.children ?? [])
        .filter((row) => row.parentId === parentId)
        .sort((a, b) => a.position - b.position)
        .map((row) => row.childId);
    const snapshot = (): WorkspaceSnapshot =>
      ({
        workspace: { id: 'ws-work' },
        items: [
          anItem(PARENT, { childrenCount: 1, childrenDone: 0 }),
          anItem(OLD_PARENT, { childrenCount: 1, childrenDone: 0 }),
          anItem(BART),
          anItem(LISA),
        ],
        filings: [{ panelId: SCENES, itemId: BART, position: 0 }],
        panels: [],
        children: [
          { parentId: PARENT, childId: LISA, position: 0 },
          { parentId: OLD_PARENT, childId: BART, position: 0 },
        ],
      }) as unknown as WorkspaceSnapshot;

    it('draws an Item leaving a Panel as a child row in the order carried, off the Panel, with the parent’s count grown', () => {
      const copy = { ...snapshot(), children: [{ parentId: PARENT, childId: LISA, position: 0 }] } as WorkspaceSnapshot;

      const drawn = drawnAhead(copy, put([BART], [BART, LISA], [{ itemId: BART, panelId: SCENES }]));

      expect(held(drawn, PARENT)).toEqual([BART, LISA]);
      expect(drawn.filings).toEqual([]);
      expect(read(drawn, PARENT)).toMatchObject({ childrenCount: 2 });
    });

    it('draws an Item leaving a parent as gone from the old one, with both parents’ counts moved', () => {
      const drawn = drawnAhead(snapshot(), put([BART], [LISA, BART], [{ itemId: BART, parentId: OLD_PARENT }]));

      expect(held(drawn, OLD_PARENT)).toEqual([]);
      expect(held(drawn, PARENT)).toEqual([LISA, BART]);
      expect(read(drawn, OLD_PARENT)).toMatchObject({ childrenCount: 0 });
      expect(read(drawn, PARENT)).toMatchObject({ childrenCount: 2 });
    });

    it('draws a reorder of a parent’s children in the new order at once, its counts unchanged', () => {
      const copy = {
        ...snapshot(),
        items: [anItem(PARENT, { childrenCount: 2, childrenDone: 0 }), anItem(BART), anItem(LISA)],
        children: [
          { parentId: PARENT, childId: LISA, position: 0 },
          { parentId: PARENT, childId: BART, position: 1 },
        ],
      } as WorkspaceSnapshot;

      const drawn = drawnAhead(copy, put([BART], [BART, LISA], []));

      expect(held(drawn, PARENT)).toEqual([BART, LISA]);
      expect(read(drawn, PARENT)).toMatchObject({ childrenCount: 2, childrenDone: 0 });
    });

    it('draws the copy as it was once the change is refused', async () => {
      const copy = snapshot();
      let refuse: (error: Error) => void = () => {};
      const queue = createChangeQueue({
        send: () => new Promise((_resolve, reject) => (refuse = reject)),
      });
      const sent = queue.enqueue(put([BART], [LISA, BART], [{ itemId: BART, parentId: OLD_PARENT }]));
      sent.catch(() => {});
      await new Promise((resolve) => setTimeout(resolve, 0));
      expect(held(queue.drawnOver(copy), PARENT)).toEqual([LISA, BART]);

      refuse(new Error('That changed while you were looking at it.'));
      await new Promise((resolve) => setTimeout(resolve, 0));

      expect(queue.drawnOver(copy)).toEqual(copy);
    });
  });
});

describe('Panels', () => {
  describe('Items combined under a new parent are drawn at once, the parent where the first one was', () => {
    const [FIRST, SECOND, OTHER, NEW, HOLDER] = [
      '11111111-1111-7111-8111-0000000000c1',
      '11111111-1111-7111-8111-0000000000c2',
      '11111111-1111-7111-8111-0000000000c3',
      '11111111-1111-7111-8111-0000000000c4',
      '11111111-1111-7111-8111-0000000000c5',
    ];
    const PANEL = '11111111-1111-7111-8111-0000000000d1';
    const combine = (leaves: { itemId: string; parentId?: string; panelId?: string }[], panelId: string | null): CommandArgs =>
      ({
        name: 'combine_under_new_parent',
        payload: {
          commandId: 'c1',
          issuedAt: AT,
          workspaceId: 'ws-work',
          parentId: NEW,
          title: 'Combined',
          description: null,
          childIds: [FIRST, SECOND],
          panelId,
          dashboardId: null,
          leaves,
        },
      }) as CommandArgs;
    const copy = (): WorkspaceSnapshot =>
      ({
        workspace: { id: 'ws-work', tenantId: 't' },
        items: [anItem(FIRST), anItem(SECOND), anItem(OTHER), anItem(HOLDER, { childrenCount: 3, childrenDone: 0 })],
        filings: [
          { panelId: PANEL, itemId: OTHER, position: 0 },
          { panelId: PANEL, itemId: FIRST, position: 1 },
          { panelId: PANEL, itemId: SECOND, position: 2 },
        ],
        panels: [],
        children: [
          { parentId: HOLDER, childId: OTHER, position: 0 },
          { parentId: HOLDER, childId: FIRST, position: 1 },
          { parentId: HOLDER, childId: SECOND, position: 2 },
        ],
      }) as unknown as WorkspaceSnapshot;
    const heldBy = (snapshot: WorkspaceSnapshot, parentId: string) =>
      (snapshot.children ?? []).filter((row) => row.parentId === parentId).sort((a, b) => a.position - b.position).map((row) => row.childId);

    it('stands in the first one’s place on its Panel, holding both, which leave the Panel', () => {
      const drawn = drawnAhead(copy(), combine([{ itemId: FIRST, panelId: PANEL }, { itemId: SECOND, panelId: PANEL }], PANEL));

      expect(drawn.filings.sort((a, b) => a.position - b.position).map((filing) => filing.itemId)).toEqual([OTHER, NEW]);
      expect(heldBy(drawn, NEW)).toEqual([FIRST, SECOND]);
      expect(read(drawn, NEW)).toMatchObject({ title: 'Combined', childrenCount: 2 });
    });

    it('stands in the first one’s place inside the parent they were picked in, with that parent’s count moved', () => {
      const drawn = drawnAhead(
        copy(),
        combine([{ itemId: FIRST, parentId: HOLDER }, { itemId: SECOND, parentId: HOLDER }], null),
      );

      expect(heldBy(drawn, HOLDER)).toEqual([OTHER, NEW]);
      expect(heldBy(drawn, NEW)).toEqual([FIRST, SECOND]);
      expect(read(drawn, HOLDER)).toMatchObject({ childrenCount: 2 });
    });

    it('stands at the top of the Panel when the first one does not leave it, as the Worker puts it', () => {
      const drawn = drawnAhead(copy(), combine([{ itemId: SECOND, panelId: PANEL }], PANEL));

      expect(drawn.filings.sort((a, b) => a.position - b.position).map((filing) => filing.itemId)).toEqual([NEW, OTHER, FIRST]);
    });

    it('stands at the end of the parent they were picked in when the first one does not leave it', () => {
      const drawn = drawnAhead(copy(), combine([{ itemId: SECOND, parentId: HOLDER }], null));

      expect(heldBy(drawn, HOLDER)).toEqual([OTHER, FIRST, NEW]);
    });

    it('is drawn once, whether or not a read already holds the new parent', () => {
      const once = drawnAhead(copy(), combine([], PANEL));

      expect(drawnAhead(once, combine([], PANEL))).toBe(once);
    });
  });
});

describe('Panels', () => {
  describe('a move naming the parents it leaves is drawn at once', () => {
    const PARENT = '11111111-1111-7111-8111-0000000000c1';
    const SCENES = '11111111-1111-7111-8111-0000000000d1';
    const move = (order: string[], fromParentIds: string[]): CommandArgs =>
      ({
        name: 'move_item_to_panel',
        payload: { commandId: 'c1', issuedAt: AT, workspaceId: 'ws-work', itemId: BART, panelId: SCENES, order, fromPanelIds: [SCENES], fromParentIds },
      }) as CommandArgs;
    const snapshot = (): WorkspaceSnapshot =>
      ({
        workspace: { id: 'ws-work' },
        items: [anItem(PARENT, { childrenCount: 2, childrenDone: 0 }), anItem(BART), anItem(LISA)],
        filings: [{ panelId: SCENES, itemId: PARENT, position: 0 }],
        panels: [],
        children: [
          { parentId: PARENT, childId: BART, position: 0 },
          { parentId: PARENT, childId: LISA, position: 1 },
        ],
      }) as unknown as WorkspaceSnapshot;

    it('draws the filing as a move does, the child row gone and the parent’s count shrunk', () => {
      const drawn = drawnAhead(snapshot(), move([BART, PARENT], [PARENT]));

      expect(drawn.filings.filter((filing) => filing.panelId === SCENES).map((filing) => filing.itemId)).toEqual([BART, PARENT]);
      expect((drawn.children ?? []).map((row) => row.childId)).toEqual([LISA]);
      expect(read(drawn, PARENT)).toMatchObject({ childrenCount: 1 });
    });

    it('draws a move naming no parent as before, every row kept', () => {
      const drawn = drawnAhead(snapshot(), move([BART, PARENT], []));

      expect((drawn.children ?? []).map((row) => row.childId)).toEqual([BART, LISA]);
      expect(read(drawn, PARENT)).toMatchObject({ childrenCount: 2 });
    });

    it('draws the copy as it was once the move is refused', async () => {
      const copy = snapshot();
      let refuse: (error: Error) => void = () => {};
      const queue = createChangeQueue({ send: () => new Promise((_resolve, reject) => (refuse = reject)) });
      const sent = queue.enqueue(move([BART, PARENT], [PARENT]));
      sent.catch(() => {});
      await new Promise((resolve) => setTimeout(resolve, 0));
      expect((queue.drawnOver(copy).children ?? []).map((row) => row.childId)).toEqual([LISA]);

      refuse(new Error('That changed while you were looking at it.'));
      await new Promise((resolve) => setTimeout(resolve, 0));

      expect(queue.drawnOver(copy)).toEqual(copy);
    });
  });
});

// "Whiteboard Panels: placing an Item on one files nothing…" (issue 2281): a card files its Item, so an Item sent to the Inbox
// or taken off its whiteboard is drawn in the Inbox, and an Item placed on a board out of it.
describe('Inbox', () => {
  describe('a card is a filing, so the Inbox is drawn without the Items with one the moment a change is made', () => {
    const BOARD = '11111111-1111-7111-8111-0000000000e1';
    const SCENES = '11111111-1111-7111-8111-0000000000d1';
    const snapshot = (): WorkspaceSnapshot =>
      ({
        workspace: { id: 'ws-work' },
        items: [anItem(BART), anItem(LISA)],
        filings: [{ panelId: SCENES, itemId: BART, position: 0 }],
        panels: [
          { id: BOARD, dashboardId: 'd', name: 'Plan', kind: 'whiteboard' },
          { id: SCENES, dashboardId: 'd', name: 'Scenes', kind: 'items' },
        ],
        children: [],
        whiteboards: { boxes: [], links: [], lines: [], lineKinds: [], layouts: [], cards: [{ id: 'k1', panelId: BOARD, itemId: BART, boxId: null, x: 0, y: 0 }, { id: 'k2', panelId: BOARD, itemId: LISA, boxId: null, x: 0, y: 0 }] },
      }) as unknown as WorkspaceSnapshot;
    const inbox = (copy: WorkspaceSnapshot) => itemsInTheInbox(copy.items, filingsThatFile(copy.filings, copy.panels, copy.whiteboards?.cards), []).map((item) => item.id);

    it('draws Move to… Inbox with every card of the Item off, so it is in the Inbox', () => {
      const drawn = drawnAhead(snapshot(), { name: 'move_item_to_panel', payload: { ...envelope(BART), panelId: null, order: [] } } as CommandArgs);

      expect(inbox(drawn)).toEqual([BART]);
      expect(drawn.whiteboards?.cards.map((card) => card.itemId)).toEqual([LISA]);
    });

    it('draws removing an Item from a whiteboard with its card off', () => {
      const kept = drawnAhead(snapshot(), { name: 'remove_item_from_panel', payload: { ...envelope(LISA), panelId: BOARD, cardId: '0190aaaa-0000-7000-8000-00000000ffff' } } as CommandArgs);
      expect(kept.whiteboards?.cards.filter((card) => card.itemId === LISA && card.panelId === BOARD).length).toBe(
        snapshot().whiteboards?.cards.filter((card) => card.itemId === LISA && card.panelId === BOARD).length,
      );
      const drawn = drawnAhead(snapshot(), { name: 'remove_item_from_panel', payload: { ...envelope(LISA), panelId: BOARD } } as CommandArgs);

      expect(inbox(drawn)).toEqual([LISA]);
      expect(drawn.whiteboards?.cards.map((card) => card.itemId)).toEqual([BART]);
    });

    it('draws removing an Item from a Panel of items with its card kept, so it is not in the Inbox', () => {
      const drawn = drawnAhead(snapshot(), { name: 'remove_item_from_panel', payload: { ...envelope(BART), panelId: SCENES } } as CommandArgs);

      expect(inbox(drawn)).toEqual([]);
      expect(drawn.whiteboards?.cards).toHaveLength(2);
    });
  });
});

// "Whiteboard Panels: a drop on a whiteboard always adds a card where other Panels ask Move or Add" (issue 2282): a filing onto a
// whiteboard is drawn as the card it writes, never as a Panel row, and a move takes off what it leaves.
describe('Inbox', () => {
  describe('a filing onto a whiteboard is drawn as a card at the point it was let go, with what a move leaves taken off', () => {
    const BOARD = '11111111-1111-7111-8111-0000000000e1';
    const SCENES = '11111111-1111-7111-8111-0000000000d1';
    const OTHER_BOARD = '11111111-1111-7111-8111-0000000000e2';
    const snapshot = (): WorkspaceSnapshot =>
      ({
        workspace: { id: 'ws-work' },
        items: [anItem(BART), anItem(LISA)],
        filings: [{ panelId: SCENES, itemId: BART, position: 0 }],
        panels: [
          { id: BOARD, dashboardId: 'd', name: 'Plan', kind: 'whiteboard' },
          { id: OTHER_BOARD, dashboardId: 'd', name: 'Ideas', kind: 'whiteboard' },
          { id: SCENES, dashboardId: 'd', name: 'Scenes', kind: 'items' },
        ],
        children: [],
        whiteboards: { boxes: [], links: [], lines: [], lineKinds: [], layouts: [], cards: [{ id: 'k0', panelId: OTHER_BOARD, itemId: BART, boxId: null, x: 5, y: 5 }] },
      }) as unknown as WorkspaceSnapshot;
    const card = { cardId: 'k1', boxId: null, x: 120, y: 80 };
    const inbox = (copy: WorkspaceSnapshot) => itemsInTheInbox(copy.items, filingsThatFile(copy.filings, copy.panels, copy.whiteboards?.cards), []).map((item) => item.id);

    it.each([
      {
        situation: 'a move from a Panel and a board',
        change: { name: 'move_item_to_panel', payload: { ...envelope(BART), panelId: BOARD, order: [BART], fromPanelIds: [SCENES, OTHER_BOARD], card } },
        filed: [],
        cards: ['k1'],
      },
      {
        situation: 'a move naming only the Panel, which leaves its other board alone',
        change: { name: 'move_item_to_panel', payload: { ...envelope(BART), panelId: BOARD, order: [BART], fromPanelIds: [SCENES], card } },
        filed: [],
        cards: ['k0', 'k1'],
      },
      {
        situation: 'an add, which leaves every place',
        change: { name: 'add_item_to_panel', payload: { ...envelope(BART), panelId: BOARD, order: [BART], card } },
        filed: [BART],
        cards: ['k0', 'k1'],
      },
    ])('draws $situation', ({ change, filed, cards }) => {
      const drawn = drawnAhead(snapshot(), change as CommandArgs);

      expect(drawn.filings.map((held) => held.itemId)).toEqual(filed);
      expect(drawn.whiteboards?.cards.map((one) => one.id)).toEqual(cards);
      expect(drawn.whiteboards?.cards.find((one) => one.id === 'k1')).toEqual({ id: 'k1', panelId: BOARD, itemId: BART, boxId: null, x: 120, y: 80 });
      // Never a Panel row for a whiteboard.
      expect(drawn.filings.some((held) => held.panelId === BOARD)).toBe(false);
    });

    it('draws a move onto a Panel of items as taking the card off the board it names', () => {
      const change = { name: 'move_item_to_panel', payload: { ...envelope(BART), panelId: SCENES, order: [BART], fromPanelIds: [OTHER_BOARD] } } as CommandArgs;

      expect(drawnAhead(snapshot(), change).whiteboards?.cards).toEqual([]);
      expect(drawnAhead(snapshot(), { name: 'add_item_to_panel', payload: change.payload } as CommandArgs).whiteboards?.cards).toHaveLength(1);
    });

    it('takes an Item out of the Inbox by drawing its card there', () => {
      const drawn = drawnAhead(snapshot(), { name: 'move_item_to_panel', payload: { ...envelope(LISA), panelId: BOARD, order: [LISA], card } } as CommandArgs);

      expect(inbox(snapshot())).toEqual([LISA]);
      expect(inbox(drawn)).toEqual([]);
    });

    it('draws nothing for an Item that has a card on that board already, as the server writes nothing', () => {
      const held = snapshot();
      const drawn = drawnAhead(held, { name: 'move_item_to_panel', payload: { ...envelope(BART), panelId: OTHER_BOARD, order: [BART], fromPanelIds: [SCENES], card } } as CommandArgs);

      expect(drawn).toEqual(held);
    });
  });

  // "Whiteboard Panels: File…, Capture and connected apps can't file onto a whiteboard" (issue 2283): a filing that names no point is
  // drawn where the rule the store places it by puts it, under the card id the store gives it, and the store's point wins on the next read.
  describe('a filing onto a whiteboard with no point is drawn at once where the store will place it', () => {
    const BOARD = '11111111-1111-7111-8111-0000000000e1';
    const SCENES = '11111111-1111-7111-8111-0000000000d1';
    const empty = (): WorkspaceSnapshot =>
      ({
        workspace: { id: 'ws-work' },
        items: [anItem(BART), anItem(LISA)],
        filings: [{ panelId: SCENES, itemId: BART, position: 0 }],
        panels: [
          { id: BOARD, dashboardId: 'd', name: 'Plan', kind: 'whiteboard' },
          { id: SCENES, dashboardId: 'd', name: 'Scenes', kind: 'items' },
        ],
        children: [],
        whiteboards: { boxes: [], links: [], lines: [], lineKinds: [], layouts: [], cards: [] },
      }) as unknown as WorkspaceSnapshot;
    const filed = (itemId: string, commandId: string, name: 'move_item_to_panel' | 'add_item_to_panel' = 'add_item_to_panel') =>
      ({ name, payload: { ...envelope(itemId), commandId, panelId: BOARD, order: [itemId] } }) as CommandArgs;

    it('puts the first card at the origin of an empty board, named from its command, out of the Inbox', () => {
      const drawn = drawnAhead(empty(), filed(LISA, 'c-lisa'));

      expect(drawn.whiteboards?.cards).toEqual([{ id: cardIdFor('c-lisa', BOARD), panelId: BOARD, itemId: LISA, boxId: null, x: 0, y: 0 }]);
      expect(itemsInTheInbox(drawn.items, filingsThatFile(drawn.filings, drawn.panels, drawn.whiteboards?.cards), []).map((item) => item.id)).not.toContain(LISA);
    });

    it('stacks the next under the last, and a move leaves the Panel it names', () => {
      const first = drawnAhead(empty(), filed(LISA, 'c-lisa'));
      const second = drawnAhead(first, { ...filed(BART, 'c-bart', 'move_item_to_panel'), payload: { ...envelope(BART), commandId: 'c-bart', panelId: BOARD, order: [BART], fromPanelIds: [SCENES] } } as CommandArgs);

      expect(second.whiteboards?.cards.map((card) => [card.itemId, card.x, card.y])).toEqual([[LISA, 0, 0], [BART, 0, CARD_HEIGHT + PLACED_GAP_Y]]);
      expect(second.filings).toEqual([]);
    });

    it('places the card for a Wide board right of a card by its wide edge, as the store does ("Whiteboard cards: long titles are cut off at a fixed 220 px…", issue 2302)', () => {
      const held = empty();
      const wide = {
        ...held,
        panels: held.panels.map((panel) => (panel.id === BOARD ? { ...panel, cardSize: 'wide' as const } : panel)),
        whiteboards: { ...held.whiteboards!, cards: [{ id: 'card-bart', panelId: BOARD, itemId: BART, boxId: null, x: 300, y: 100 }] },
      };

      const drawn = drawnAhead(wide, filed(LISA, 'c-lisa'));

      expect(drawn.whiteboards?.cards.find((card) => card.itemId === LISA)).toMatchObject({ x: 300 + CARD_WIDTHS.wide + PLACED_GAP_X, y: 100 });
    });

    it('draws a capture naming the whiteboard as a note with its card, out of the Inbox', () => {
      const drawn = drawnAhead(empty(), { name: 'capture_item', payload: { ...envelope('11111111-1111-7111-8111-0000000000f1'), commandId: 'c-note', message: 'check the hinges', panelIds: [BOARD] } } as CommandArgs);

      expect(drawn.whiteboards?.cards).toEqual([{ id: cardIdFor('c-note', BOARD), panelId: BOARD, itemId: '11111111-1111-7111-8111-0000000000f1', boxId: null, x: 0, y: 0 }]);
      expect(drawn.filings.some((held) => held.panelId === BOARD)).toBe(false);
    });
  });
});

// "Waiting for reply: ending a wait, or their reply in a followed conversation, leaves the wrong due date" (issue 1952).
describe('Settings', () => {
  describe('a Follow-ups number chosen shows in every Workspace the moment it is chosen, before the server has answered', () => {
    it.each([
      { situation: 'the days to answer a reply', name: 'set_reply_days', field: 'replyDays' as const, days: 4 },
      { situation: 'the days to wait for a reply', name: 'set_follow_up_days', field: 'followUpDays' as const, days: 9 },
    ])('$situation, drawn over whichever Workspace is held', ({ name, field, days }) => {
      const change = { name, payload: { commandId: 'c1', issuedAt: AT, workspaceId: 'account', days } } as CommandArgs;
      const held = { ...workspace([anItem(BART)]), followUpDays: 3, replyDays: 1 } as WorkspaceSnapshot;

      expect(drawnAhead(held, change)[field]).toBe(days);
    });
  });
});

describe('Onboarding', () => {
  describe('a hint settled is remembered by every Workspace the moment it is, before the server has answered', () => {
    const settle = (how: 'seen') =>
      ({ name: 'settle_guide', payload: { commandId: 'c1', issuedAt: AT, workspaceId: 'account', name: 'whiteboard', how } }) as CommandArgs;

    it('adds the guide to what the copy holds, so the hint does not show again before the answer', () => {
      const held = workspace([anItem(BART)]);

      expect(drawnAhead(held, settle('seen')).guides).toEqual([{ name: 'whiteboard', how: 'seen', settledAt: AT }]);
    });

    it('keeps the first one where the copy already holds the guide, as the server does', () => {
      const held = { ...workspace([anItem(BART)]), guides: [{ name: 'whiteboard', how: 'seen', settledAt: '2026-12-01T09:00:00.000Z' }] } as WorkspaceSnapshot;

      expect(drawnAhead(held, settle('seen')).guides).toEqual([{ name: 'whiteboard', how: 'seen', settledAt: '2026-12-01T09:00:00.000Z' }]);
    });
  });
});

describe('Panels', () => {
  describe('a note kept inside an Item, or under a heading, shows there the moment it is kept, before it lands', () => {
    const PARENT = '11111111-1111-7111-8111-0000000000b1';
    const FIRST = '11111111-1111-7111-8111-0000000000b2';
    const SECOND = '11111111-1111-7111-8111-0000000000b3';
    const CARD = '11111111-1111-7111-8111-0000000000b4';
    const BESLIST = '11111111-1111-7111-8111-0000000000c1';
    const captured = (over: Record<string, unknown> = {}): CommandArgs =>
      ({ name: 'capture_item', payload: { ...envelope(BART), commandId: 'c-capture', message: 'check the hinges', ...over } }) as CommandArgs;
    const parentsCopy = (): WorkspaceSnapshot =>
      ({
        workspace: { id: 'ws-work', tenantId: 'tenant' },
        items: [anItem(PARENT, { workspaceId: 'ws-work', workspaceDecided: true, childrenCount: 2, childrenDone: 0 } as Partial<Item>), anItem(FIRST), anItem(SECOND)],
        filings: [],
        panels: [],
        children: [
          { parentId: PARENT, childId: FIRST, position: 0 },
          { parentId: PARENT, childId: SECOND, position: 1 },
        ],
      }) as unknown as WorkspaceSnapshot;
    const childrenOfParent = (copy: WorkspaceSnapshot) =>
      (copy.children ?? []).filter((row) => row.parentId === PARENT).sort((a, b) => a.position - b.position).map((row) => row.childId);

    it('is the parent’s last child, counted by it, and no Inbox row', () => {
      const drawn = drawnAhead(parentsCopy(), captured({ parentId: PARENT }));

      expect(childrenOfParent(drawn)).toEqual([FIRST, SECOND, BART]);
      expect(read(drawn, PARENT)).toMatchObject({ childrenCount: 3 });
      expect(itemsInTheInbox(drawn.items, [], drawn.children ?? []).map((item) => item.id)).not.toContain(BART);
    });

    it('is a parent’s only child where it held none, and the parent counts it', () => {
      const bare = { ...parentsCopy(), children: [], items: [anItem(PARENT, { workspaceId: 'ws-work', workspaceDecided: true, childrenCount: 0, childrenDone: 0 } as Partial<Item>)] } as unknown as WorkspaceSnapshot;

      const drawn = drawnAhead(bare, captured({ parentId: PARENT }));

      expect(childrenOfParent(drawn)).toEqual([BART]);
      expect(read(drawn, PARENT)).toMatchObject({ childrenCount: 1 });
    });

    it('is drawn once, and not at all inside a parent the copy does not hold, as the store skips it', () => {
      const once = drawnAhead(drawnAhead(parentsCopy(), captured({ parentId: PARENT })), captured({ parentId: PARENT }));
      const skipped = drawnAhead(parentsCopy(), captured({ parentId: '11111111-1111-7111-8111-0000000000ff' }));

      expect(childrenOfParent(once)).toEqual([FIRST, SECOND, BART]);
      expect(childrenOfParent(skipped)).toEqual([FIRST, SECOND]);
      expect(itemsInTheInbox(skipped.items, [], skipped.children ?? []).map((item) => item.id)).toContain(BART);
    });

    const board = (): WorkspaceSnapshot =>
      ({
        workspace: { id: 'ws-work', tenantId: 'tenant' },
        items: [anItem(CARD)],
        filings: [{ panelId: 'p-board', itemId: CARD, position: 0 }],
        panels: [{ id: 'p-board', kind: 'items', stageListId: 'list-1' }],
        stageLists: [{ id: 'list-1', stages: [{ id: BESLIST, name: 'Beslist', deleted: false }], endings: [] }],
      }) as unknown as WorkspaceSnapshot;

    it('under a heading is on the Panel at the top, with its category and its column’s stage', () => {
      const drawn = drawnAhead(board(), captured({ panelIds: ['p-board'], category: 'Natuur', started: true, stageId: BESLIST }));

      expect(drawn.filings.filter((filing) => filing.panelId === 'p-board').sort((a, b) => a.position - b.position).map((filing) => filing.itemId)).toEqual([BART, CARD]);
      expect(read(drawn, BART)).toMatchObject({ category: 'Natuur', stageId: BESLIST });
      expect(read(drawn, BART)!.startedAt).not.toBeNull();
    });

    it('in To do has the category and no start, and in a stage that is gone is To do as the store makes it', () => {
      const todo = drawnAhead(board(), captured({ panelIds: ['p-board'], category: 'Natuur' }));
      const gone = drawnAhead(board(), captured({ panelIds: ['p-board'], category: 'Natuur', started: true, stageId: '11111111-1111-7111-8111-0000000000cc' }));

      expect(read(todo, BART)).toMatchObject({ category: 'Natuur', startedAt: null, stageId: null });
      expect(read(gone, BART)).toMatchObject({ category: 'Natuur', startedAt: null, stageId: null });
    });
  });
});

describe('Capture', () => {
  describe('a capture holding only files shows in the Inbox the moment it is kept, titled by its first file', () => {
    const SCREENSHOT = { id: '11111111-1111-7111-8111-0000000000e1', name: 'Screenshot_20261203-142210.png', type: 'image/png' };
    const wordless = (over: Record<string, unknown> = {}): CommandArgs =>
      ({ name: 'capture_item', payload: { ...envelope(BART), commandId: 'c-capture', message: '', files: [SCREENSHOT], ...over } }) as CommandArgs;
    const empty = () => ({ workspace: { id: 'ws-work', tenantId: 'tenant' }, items: [], filings: [], panels: [] }) as unknown as WorkspaceSnapshot;

    it('is an Inbox row named by the file, with no description and no captured message', () => {
      const drawn = drawnAhead(empty(), wordless());

      expect(itemsInTheInbox(drawn.items, [], drawn.children ?? []).map((item) => item.id)).toEqual([BART]);
      expect(read(drawn, BART)).toMatchObject({ title: SCREENSHOT.name, description: null, capturedMessage: null });
    });

    it('is named by the first of several files, cut to the title cap', () => {
      const long = { ...SCREENSHOT, name: `${'x'.repeat(240)}.png` };

      const drawn = drawnAhead(empty(), wordless({ files: [long, SCREENSHOT] }));

      expect(read(drawn, BART)!.title).toBe('x'.repeat(200));
    });

    it('is named by its words where it has them, files or not', () => {
      const drawn = drawnAhead(empty(), wordless({ message: 'check the hinges' }));

      expect(read(drawn, BART)).toMatchObject({ title: 'check the hinges', capturedMessage: 'check the hinges' });
    });
  });
});

describe('Reading digest', () => {
  describe('a thumb on a story shows the moment it is pressed (issue 2447)', () => {
    const story = (itemId: string, rating: 'up' | 'down' | null = null) => ({ itemId, rating, link: null, mails: [] });
    const withStories = () => ({ ...workspace([anItem(BART), anItem(LISA)]), stories: [story(BART), story(LISA, 'up')] }) as unknown as WorkspaceSnapshot;
    const rate = (itemId: string, rating: 'up' | 'down' | null) => ({ name: 'rate_story', payload: { ...envelope(itemId), rating } }) as CommandArgs;

    it('finishes the Item with an up, as Done does, and keeps the other story, leaving the held copy to go back to if it is refused', () => {
      const copy = withStories();

      const up = drawnAhead(copy, rate(BART, 'up'));

      expect(up.stories?.map((one) => one.rating)).toEqual(['up', 'up']);
      expect(up.items.find((item) => item.id === BART)?.completedAt).not.toBeNull();
      expect(up.items.find((item) => item.id === LISA)?.completedAt).toBeNull();
      expect(copy).toEqual(withStories());
    });

    it('draws only the thumb for one taken off, and for an Undo, whose Item waits for the next read', () => {
      const up = drawnAhead(withStories(), rate(BART, 'up'));

      for (const undo of [{ reopens: true }, {}]) {
        const off = drawnAhead(up, { name: 'rate_story', payload: { ...envelope(BART), rating: null, ...undo } } as CommandArgs);
        expect(off.stories?.find((one) => one.itemId === BART)?.rating).toBeNull();
        expect(off.items).toEqual(up.items);
      }
      // An Undo giving back a thumb down is no dismissal.
      const back = drawnAhead(up, { name: 'rate_story', payload: { ...envelope(BART), rating: 'down', reopens: true } } as CommandArgs);
      expect(back.stories?.find((one) => one.itemId === BART)?.rating).toBe('down');
      expect(back.items).toEqual(up.items);
    });

    it('takes the Item off the Panel with a down, as dismissing it does, and keeps the other story as it was', () => {
      const down = drawnAhead(withStories(), rate(BART, 'down'));

      expect(down.items.map((item) => item.id)).toEqual([LISA]);
      expect(down.stories?.find((one) => one.itemId === LISA)?.rating).toBe('up');
    });

    it('draws nothing for a thumb on an Item that is no story', () => {
      const copy = withStories();

      expect(drawnAhead(copy, rate('99999999-9999-7999-8999-999999999999', 'up'))).toEqual(copy);
    });

    it('is kept drawn until a read covers it', () => {
      expect(DRAWN_AHEAD.has('rate_story')).toBe(true);
    });
  });
});