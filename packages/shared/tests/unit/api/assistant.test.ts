import { describe, expect, it } from 'vitest';
import {
  ASSISTANT_BARS_LIMIT,
  ASSISTANT_CARDS_LIMIT,
  ASSISTANT_LIST_LIMIT,
  assistantActSchema,
  assistantCardAnswerSchema,
  assistantPartSchema,
  continuationOf,
  isContinuation,
  replyAfter,
  type AssistantReply,
} from '../../../src/api/assistant.js';

/**
 * L1: the ids of replies that go on from another, and what a reply ending
 * does to a lookup still running. What the Worker and the tab do with them is
 * in their own tests.
 */

const FIRST = '0190b6a2-7a6e-7c3d-9f00-000000000001';

describe('Assistant', () => {
  describe('a reply that goes on from another has an id both tabs work out alike', () => {
    it('counts instead of growing, so a chain of them stays the first one’s length and a counter', () => {
      const ids = [FIRST];
      for (let step = 0; step < 100; step += 1) ids.push(continuationOf(ids.at(-1)!));

      expect(ids.slice(0, 4)).toEqual([FIRST, `${FIRST}.continued`, `${FIRST}.continued2`, `${FIRST}.continued3`]);
      expect(ids.at(-1)).toBe(`${FIRST}.continued100`);
      expect(new Set(ids).size).toBe(ids.length);
      expect(ids.at(-1)!.length).toBeLessThan(FIRST.length + 20);
    });

    it('tells a reply that went on from another by its id', () => {
      expect([FIRST, `${FIRST}.continued`, `${FIRST}.continued12`].map(isContinuation)).toEqual([false, true, true]);
    });
  });

  describe('a lookup still running when its reply ends will not finish', () => {
    it('is shown as failed, and one that finished is left alone', () => {
      const reply: AssistantReply = {
        id: FIRST,
        position: 1,
        asked: 'Q',
        parts: [
          { kind: 'lookup', id: 'a', tool: 'find_items', state: 'done' },
          { kind: 'lookup', id: 'b', tool: 'find_items', state: 'running' },
        ],
        status: 'running',
        reason: null,
        startedAt: '2026-12-17T10:00:00.000Z',
        settledAt: null,
      };

      const ended = replyAfter(reply, { type: 'settled', status: 'stopped', reason: null, settledAt: '2026-12-17T10:00:01.000Z' });

      expect(ended.parts.map((part) => part.kind === 'lookup' && part.state)).toEqual(['done', 'failed']);
    });

    it('while a change being made may have been made, on its own line or on a card (issue 2409)', () => {
      const change = { what: 'change' as const, itemId: 'i1', workspaceId: 'w1', title: 'Pay rent', fields: [], why: null };
      const reply: AssistantReply = {
        id: FIRST,
        position: 1,
        asked: 'Q',
        parts: [
          { kind: 'change', id: 'c1', ...change, state: 'done' },
          { kind: 'change', id: 'c2', ...change, state: 'making' },
          { kind: 'card', id: FIRST, answer: 'yes', changes: [{ id: 'c3', ...change, state: 'making' }] },
        ],
        status: 'running',
        reason: null,
        startedAt: '2026-12-17T10:00:00.000Z',
        settledAt: null,
      };

      const ended = replyAfter(reply, { type: 'settled', status: 'stopped', reason: null, settledAt: '2026-12-17T10:00:01.000Z' });

      expect(ended.parts.map((part) => (part.kind === 'change' ? part.state : part.kind === 'card' ? part.changes[0]!.state : null))).toEqual(['done', 'unknown', 'unknown']);
    });

    it.each([
      { situation: 'stopped after Yes', answer: 'yes' as const, status: 'stopped' as const, shows: { answer: 'yes', state: 'declined' } },
      { situation: 'stopped before the card was answered', answer: 'waiting' as const, status: 'stopped' as const, shows: { answer: 'no', state: 'declined' } },
      { situation: 'ended at the card', answer: 'waiting' as const, status: 'waiting' as const, shows: { answer: 'waiting', state: 'asked' } },
    ])('a change still asked on a card $situation: $shows', ({ answer, status, shows }) => {
      const change = { what: 'delete' as const, itemId: 'i1', workspaceId: 'w1', title: 'Pay rent', fields: [], why: null };
      const reply: AssistantReply = {
        id: FIRST,
        position: 1,
        asked: 'Q',
        parts: [{ kind: 'card', id: FIRST, answer, changes: [{ id: 'c1', ...change, state: 'asked' }] }],
        status: 'running',
        reason: null,
        startedAt: '2026-12-17T10:00:00.000Z',
        settledAt: null,
      };

      const [card] = replyAfter(reply, { type: 'settled', status, reason: null, settledAt: '2026-12-17T10:00:01.000Z' }).parts;

      expect(card).toMatchObject({ answer: shows.answer, changes: [{ state: shows.state }] });
    });
  });

  describe('cards and a chart are parts a reply is drawn from, with their own limits', () => {
    const cards = { kind: 'items', id: 't1', title: null, ids: ['a'] };
    const chart = { kind: 'chart', id: 't2', title: 'Open', unit: null, data: [{ label: 'Inbox', value: 0 }] };

    it('hold a zero, a long name cut by the limit and no Item’s words', () => {
      expect(assistantPartSchema.safeParse(cards).success).toBe(true);
      expect(assistantPartSchema.safeParse(chart).success).toBe(true);
      expect(assistantPartSchema.safeParse({ ...cards, ids: Array(ASSISTANT_CARDS_LIMIT + 1).fill('a') }).success).toBe(false);
      expect(assistantPartSchema.safeParse({ ...chart, data: Array(ASSISTANT_BARS_LIMIT + 1).fill({ label: 'x', value: 1 }) }).success).toBe(false);
      expect(assistantPartSchema.safeParse({ ...chart, data: [{ label: 'x', value: Number.NaN }] }).success).toBe(false);
    });

    it('are added to a reply and then replaced where they come again under the same id, as a lookup is', () => {
      const reply: AssistantReply = { id: FIRST, position: 1, asked: 'Q', parts: [{ kind: 'lookup', id: 't1', tool: 'show_items', state: 'running' }], status: 'running', reason: null, startedAt: 'x', settledAt: null };
      const shown = replyAfter(reply, { type: 'part', part: { kind: 'items', id: 't1', title: 'Late', ids: ['a'] } });
      expect(shown.parts).toEqual([{ kind: 'items', id: 't1', title: 'Late', ids: ['a'] }]);
      expect(replyAfter(shown, { type: 'act', id: 't3', act: { kind: 'open_item', itemId: null, workspaceId: null } })).toBe(shown);
    });
  });

  describe('a list of new Items is a part with each Item\'s own state (issue 2410)', () => {
    const proposal = { description: null, nextAction: null, priority: null, dueDate: null, workspaceId: 'w1', panelId: null };
    const item = (id: string, state: 'asked' | 'making' | 'done') => ({ id, what: 'add' as const, itemId: null, workspaceId: null, title: id, fields: [], why: null, state, proposal });
    const list = { kind: 'list' as const, id: 't1', answer: 'waiting' as const, items: [item('t1~1', 'asked'), item('t1~2', 'making'), item('t1~3', 'done')] };

    it('holds at most what a list holds, and an Item carries what a person may edit', () => {
      expect(assistantPartSchema.safeParse(list).success).toBe(true);
      expect(assistantPartSchema.safeParse({ ...list, items: Array(ASSISTANT_LIST_LIMIT + 1).fill(item('x', 'asked')) }).success).toBe(false);
      expect(assistantPartSchema.safeParse({ ...list, items: [{ ...item('x', 'asked'), proposal: { ...proposal, priority: 'urgent' } }] }).success).toBe(false);
    });

    it('ended while one is being added, that one may have been added, and the Items still waiting stay so', () => {
      const reply: AssistantReply = { id: FIRST, position: 1, asked: 'Q', parts: [list], status: 'running', reason: null, startedAt: 'x', settledAt: null };

      const [ended] = replyAfter(reply, { type: 'settled', status: 'stopped', reason: null, settledAt: 'y' }).parts;

      expect(ended).toMatchObject({ kind: 'list', items: [{ state: 'asked' }, { state: 'unknown' }, { state: 'done' }] });
    });

    it('is answered with the Items kept, each by its id and only the fields a person edits', () => {
      const kept = { id: 't1~1', title: 'Pay the rent', description: null, nextAction: null, priority: 'high', dueDate: '2026-12-20', panelId: null };

      expect(assistantCardAnswerSchema.safeParse({ yes: true, items: [kept] }).success).toBe(true);
      expect(assistantCardAnswerSchema.safeParse({ yes: false }).success).toBe(true);
      expect(assistantCardAnswerSchema.safeParse({ yes: true, items: [{ ...kept, priority: 'urgent' }] }).success).toBe(false);
      expect(assistantCardAnswerSchema.safeParse({ yes: true, items: Array(ASSISTANT_LIST_LIMIT + 1).fill(kept) }).success).toBe(false);
    });
  });

  describe('what a tab is asked to do names where, and nothing it could not read is let through', () => {
    it('knows each act and refuses one it does not', () => {
      const acts = [
        { kind: 'go_to', workspaceId: 'w', page: 'dashboard', dashboardId: 'd' },
        { kind: 'open_item', itemId: null, workspaceId: null },
        { kind: 'show_on_dashboard', itemId: 'i', workspaceId: 'w' },
        { kind: 'filter_dashboard', dashboardId: 'd', workspaceId: 'w', filter: { text: '', statuses: [], priorities: [], due: null, waiting: false } },
        { kind: 'pick_items', dashboardId: 'd', workspaceId: 'w', itemIds: ['i'] },
      ];
      expect(acts.map((act) => assistantActSchema.safeParse(act).success)).toEqual([true, true, true, true, true]);
      expect(assistantActSchema.safeParse({ kind: 'delete_item', itemId: 'i' }).success).toBe(false);
    });
  });
});
