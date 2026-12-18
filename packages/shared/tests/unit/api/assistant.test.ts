import { describe, expect, it } from 'vitest';
import {
  ASSISTANT_BARS_LIMIT,
  ASSISTANT_CARDS_LIMIT,
  ASSISTANT_FILES_BYTES,
  ASSISTANT_LIST_LIMIT,
  CLAUDE_PICTURE_BYTES,
  filesRefusal,
  kindOfFile,
  pictureSides,
  sidesRefusal,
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

  describe('a file is what its bytes say, and is refused before it is sent (issue 2411)', () => {
    const bytes = (...parts: (string | number[])[]) => new Uint8Array(parts.flatMap((part) => (typeof part === 'string' ? [...part].map((letter) => letter.charCodeAt(0)) : part)));
    const le16 = (n: number) => [n & 0xff, n >> 8];
    const be16 = (n: number) => [n >> 8, n & 0xff];
    const be32 = (n: number) => [n >>> 24, (n >> 16) & 0xff, (n >> 8) & 0xff, n & 0xff];

    it('knows each kind by its first bytes, and nothing else as one', () => {
      expect(kindOfFile(bytes([0x89], 'PNG', [0x0d, 0x0a, 0x1a, 0x0a]))).toBe('image/png');
      expect(kindOfFile(bytes([0xff, 0xd8, 0xff, 0xe0]))).toBe('image/jpeg');
      expect(kindOfFile(bytes('GIF89a'))).toBe('image/gif');
      expect(kindOfFile(bytes('RIFF', [0, 0, 0, 0], 'WEBPVP8 '))).toBe('image/webp');
      expect(kindOfFile(bytes([0xef, 0xbb, 0xbf], '%PDF-1.7'))).toBe('application/pdf');
      expect(kindOfFile(bytes('Call Anna on Monday'))).toBeNull();
      expect(kindOfFile(bytes('RIFF', [0, 0, 0, 0], 'WAVE'))).toBeNull();
    });

    it("reads a picture's sides from its header, in each kind", () => {
      const png = bytes([0x89], 'PNG', [0x0d, 0x0a, 0x1a, 0x0a], be32(13), 'IHDR', be32(9000), be32(20));
      const gif = bytes('GIF89a', le16(640), le16(480));
      // A JPEG's frame comes after other segments, which are stepped over by their lengths.
      const jpeg = bytes([0xff, 0xd8, 0xff, 0xe0], be16(4), [0, 0], [0xff, 0xc0], be16(17), [8], be16(300), be16(400), [3]);
      const vp8x = bytes('RIFF', [0, 0, 0, 0], 'WEBPVP8X', [0, 0, 0, 0, 0, 0, 0, 0], [0x3f, 0x1f, 0], [0x0f, 0, 0]);
      expect([png, gif, jpeg, vp8x].map(pictureSides)).toEqual([
        { width: 9000, height: 20 },
        { width: 640, height: 480 },
        { width: 400, height: 300 },
        { width: 8000, height: 16 },
      ]);
      expect(pictureSides(bytes([0xff, 0xd8, 0xff]))).toBeNull();
    });

    it('takes exactly the most together and refuses a byte more, and a picture over what Claude takes, naming it', () => {
      const half = { name: 'a.pdf', type: 'application/pdf', size: ASSISTANT_FILES_BYTES / 2 };
      expect(filesRefusal([half, { ...half, name: 'b.pdf' }])).toBeNull();
      expect(filesRefusal([half, { ...half, name: 'b.pdf', size: half.size + 1 }])).toBe('These files are over 10 MB together, the most one message takes.');
      expect(filesRefusal([{ name: 'big.jpg', type: 'image/jpeg', size: CLAUDE_PICTURE_BYTES }])).toBeNull();
      expect(filesRefusal([{ name: 'big.jpg', type: 'image/jpeg', size: CLAUDE_PICTURE_BYTES + 1 }])).toBe('“big.jpg” is over 3.75 MB, the most Claude takes for one picture.');
      expect(filesRefusal([{ name: 'notes.txt', type: 'text/plain', size: 10 }])).toBe("“notes.txt” is not a picture or a PDF, so it can't be sent.");
      expect(sidesRefusal('wide.png', { width: 8001, height: 10 })).toBe('“wide.png” is 8,001 × 10 pixels. Claude takes a picture of at most 8,000 pixels a side.');
      expect(sidesRefusal('fine.png', { width: 8000, height: 8000 })).toBeNull();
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
