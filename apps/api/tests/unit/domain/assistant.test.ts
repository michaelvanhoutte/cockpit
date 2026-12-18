import { describe, expect, it } from 'vitest';
import {
  LOOKUP_CHARACTERS,
  MEMORY_AFTER_A_CUT,
  MEMORY_TOKENS,
  PDF_PAGE_TOKENS,
  PICTURE_TOKENS,
  affords,
  cardOf,
  filesToSend,
  fitted,
  listOf,
  listOwnerOf,
  memoryIn,
  rememberedFor,
  shownReply,
  spentAlso,
  spentOn,
  tokensIn,
  tokensInFile,
  tokensOutWhenStopped,
  tokensSent,
  whereOf,
  within,
  withoutEarlierFiles,
  type SaidMessage,
  type SavedReply,
} from '../../../src/domain/assistant.js';

/**
 * L1: how much of a long conversation Claude is sent, and what the chat is
 * shown of a saved reply. That a conversation is saved and read back this way is
 * tests/integration/http/assistant.test.ts.
 */

/** A reply of about `tokens` tokens, half in the question and half in the answer. */
function reply(position: number, tokens: number): SaidMessage[] {
  const words = 'x'.repeat(Math.floor((tokens * 3) / 2));
  return [
    { replyPosition: position, role: 'person', content: [{ type: 'text', text: words }] },
    { replyPosition: position, role: 'assistant', content: [{ type: 'text', text: words }] },
  ];
}

/** A conversation of `count` replies, and the question after it. */
const conversation = (count: number, tokensEach: number): SaidMessage[] => [
  ...Array.from({ length: count }, (_, index) => reply(index + 1, tokensEach)).flat(),
  { replyPosition: count + 1, role: 'person', content: [{ type: 'text', text: 'And tomorrow?' }] },
];

const sizeOf = (said: readonly SaidMessage[]) => said.reduce((sum, one) => sum + tokensIn(JSON.stringify(one.content)), 0);

describe('Assistant', () => {
  describe('Claude reads the recent part of a long conversation', () => {
    it('reads all of one that is under 30,000 tokens', () => {
      const said = conversation(10, 2_500);
      expect(sizeOf(said)).toBeLessThan(MEMORY_TOKENS);
      expect(within(rememberedFor(11, null, said), said)).toEqual(said);
    });

    it('counts what Claude is sent and not the cards and charts only the chat draws', () => {
      const chart = { kind: 'chart' as const, title: 'T', unit: null, data: Array.from({ length: 30 }, (_, at) => ({ label: `${at}`.repeat(60), value: at })) };
      const said: SaidMessage[] = Array.from({ length: 60 }, (_, at): SaidMessage[] => [
        { replyPosition: at + 1, role: 'person', content: [{ type: 'text', text: 'Chart it.' }] },
        { replyPosition: at + 1, role: 'assistant', content: [{ type: 'tool_use', id: `t${at}`, name: 'show_chart', input: {} }] },
        { replyPosition: at + 1, role: 'tools', content: [{ type: 'tool_result', toolUseId: `t${at}`, text: 'Shown as a bar chart.', failed: false, shows: chart }] },
      ]).flat();
      said.push({ replyPosition: 61, role: 'person', content: [{ type: 'text', text: 'And now?' }] });
      expect(sizeOf(said)).toBeGreaterThan(MEMORY_TOKENS);
      expect(rememberedFor(61, null, said)).toEqual({ fromReply: 0, lookupsFromReply: 0 });
    });

    it('reads the recent part of a longer one, starting at a message of yours', () => {
      const said = conversation(20, 2_500);
      expect(sizeOf(said)).toBeGreaterThan(MEMORY_TOKENS);
      const read = within(rememberedFor(21, null, said), said);
      expect(read[0]!.role).toBe('person');
      expect(read).toEqual(said.slice(-read.length));
      expect(sizeOf(read)).toBeLessThanOrEqual(MEMORY_AFTER_A_CUT);
      expect(read.length).toBeGreaterThan(5);
    });

    it('starts at the same place one message later, so the part already sent stays the same', () => {
      const said = conversation(20, 2_500);
      const memory = rememberedFor(21, null, said);
      const later = [...said, { ...said.at(-1)!, role: 'assistant' as const }, { ...said.at(-1)!, replyPosition: 22 }];
      expect(rememberedFor(22, memory, later)).toEqual(memory);
      const before = within(memory, said);
      expect(within(memory, later).slice(0, before.length)).toEqual(before);
    });

    it('always reads the new message, however long the one before it was', () => {
      const said = conversation(1, 60_000);
      expect(within(rememberedFor(2, null, said), said)).toEqual(said.slice(-1));
    });

    describe('for Continue, which has no words of its own', () => {
      const goesOn = (position: number): SaidMessage => ({ replyPosition: position, role: 'person', content: [{ type: 'continue' }] });
      const lookedUp = (position: number): SaidMessage => ({
        replyPosition: position,
        role: 'tools',
        content: [{ type: 'tool_result', toolUseId: 't1', text: 'y'.repeat(2_000), failed: false }],
      });

      it('keeps the reply it goes on from, however long that one is, with its lookups whole', () => {
        const said = [...conversation(1, 60_000).slice(0, 2), lookedUp(1), goesOn(2)];
        const memory = rememberedFor(2, null, said);

        expect(memory).toEqual({ fromReply: 1, lookupsFromReply: 1 });
        expect(within(memory, said)).toEqual(said);
      });

      it('goes back to the first question where a reply that went on is itself gone on from', () => {
        const said: SaidMessage[] = [...conversation(1, 60_000).slice(0, 2), goesOn(2), { replyPosition: 2, role: 'assistant', content: [{ type: 'text', text: 'z'.repeat(90_000) }] }, goesOn(3)];

        expect(rememberedFor(3, null, said).fromReply).toBe(1);
      });

      it('moves an ordinary message on as before', () => {
        const said = conversation(1, 60_000);
        expect(rememberedFor(2, null, said).fromReply).toBe(2);
      });
    });

    it('cuts what it looked up earlier short before it forgets an answer', () => {
      const list = 'A title\n'.repeat(15_000);
      const said: SaidMessage[] = [
        { replyPosition: 1, role: 'person', content: [{ type: 'text', text: 'What needs me today?' }] },
        { replyPosition: 1, role: 'assistant', content: [{ type: 'tool_use', id: 't1', name: 'find_items', input: {} }] },
        { replyPosition: 1, role: 'tools', content: [{ type: 'tool_result', toolUseId: 't1', text: list, failed: false }] },
        { replyPosition: 1, role: 'assistant', content: [{ type: 'text', text: 'Two things.' }] },
        { replyPosition: 2, role: 'person', content: [{ type: 'text', text: 'Tell me about the second.' }] },
      ];
      const read = within(rememberedFor(2, null, said), said);
      expect(read).toHaveLength(5);
      expect(read[3]).toEqual(said[3]);
      expect(JSON.stringify(read[2])).toContain('Cut short');
      expect(sizeOf(read)).toBeLessThan(1_000);
    });

    it('keeps its place with the message it answers', () => {
      const memory = { fromReply: 4, lookupsFromReply: 9 };
      expect(memoryIn({ replyPosition: 9, role: 'person', content: [{ type: 'text', text: 'Hi' }, { type: 'memory', memory }] })).toEqual(memory);
      expect(memoryIn(undefined)).toBeNull();
    });
  });

  describe('the chat shows what was said and that something was looked up, never what was read', () => {
    const saved: SavedReply = { id: 'r1', position: 1, status: 'interrupted', reason: null, startedAt: '2026-12-17T09:00:00.000Z', settledAt: '2026-12-17T09:01:00.000Z' };

    it('in the order it came, a lookup that was cut off among them', () => {
      const shown = shownReply(saved, [
        { replyPosition: 1, role: 'person', content: [{ type: 'where', where: {} as never }, { type: 'text', text: 'What is late?' }] },
        { replyPosition: 1, role: 'assistant', content: [{ type: 'text', text: 'Let me look.' }, { type: 'tool_use', id: 't1', name: 'find_items', input: {} }] },
        { replyPosition: 1, role: 'tools', content: [{ type: 'tool_result', toolUseId: 't1', text: 'Secret title', failed: false }] },
        { replyPosition: 1, role: 'assistant', content: [{ type: 'tool_use', id: 't2', name: 'find_items', input: {} }] },
        { replyPosition: 2, role: 'person', content: [{ type: 'text', text: 'Another reply' }] },
      ]);
      expect(shown).toMatchObject({ id: 'r1', asked: 'What is late?', status: 'interrupted' });
      expect(shown.parts.map((part) => (part.kind === 'words' ? part.text : part.kind === 'lookup' ? `${part.tool} ${part.state}` : part.kind))).toEqual([
        'Let me look.',
        'find_items done',
        'find_items failed',
      ]);
      expect(JSON.stringify(shown)).not.toContain('Secret title');
    });
  });

  describe('cards and a chart are kept with the answer of the tool that showed them, and keep no Item’s words', () => {
    const saved: SavedReply = { id: 'r1', position: 1, status: 'done', reason: null, startedAt: '2026-12-17T09:00:00.000Z', settledAt: '2026-12-17T09:01:00.000Z' };
    const asked: SaidMessage = { replyPosition: 1, role: 'person', content: [{ type: 'text', text: 'What is late?' }] };

    it('in the place of the tool’s line, and a refused one stays a line that failed', () => {
      const shown = shownReply(saved, [
        asked,
        {
          replyPosition: 1,
          role: 'assistant',
          content: [
            { type: 'tool_use', id: 't1', name: 'show_items', input: { item_ids: ['a'] } },
            { type: 'tool_use', id: 't2', name: 'show_chart', input: {} },
            { type: 'tool_use', id: 't3', name: 'show_chart', input: {} },
          ],
        },
        {
          replyPosition: 1,
          role: 'tools',
          content: [
            { type: 'tool_result', toolUseId: 't1', text: 'Shown.', failed: false, shows: { kind: 'items', title: 'Late', ids: ['a'] } },
            { type: 'tool_result', toolUseId: 't2', text: 'Shown.', failed: false, shows: { kind: 'chart', title: 'Open', unit: null, data: [{ label: 'Inbox', value: 0 }] } },
            { type: 'tool_result', toolUseId: 't3', text: 'Each bar needs a label.', failed: true },
          ],
        },
      ]);

      expect(shown.parts).toEqual([
        { kind: 'items', id: 't1', title: 'Late', ids: ['a'] },
        { kind: 'chart', id: 't2', title: 'Open', unit: null, data: [{ label: 'Inbox', value: 0 }] },
        { kind: 'lookup', id: 't3', tool: 'show_chart', state: 'failed' },
      ]);
    });

  });

  describe('a card says how it was answered from what became of its changes (issue 2409)', () => {
    const held = (status: 'waiting' | 'started' | 'done' | 'declined') => ({
      toolUseId: 'c1',
      status,
      card: true,
      shown: { what: 'delete' as const, itemId: 'i1', workspaceId: 'w1', title: 'Pay rent', fields: [], why: null },
    });

    it.each([
      { situation: 'waiting', reply: 'waiting' as const, change: held('waiting'), answer: 'waiting' },
      { situation: 'Yes, its changes being made', reply: 'running' as const, change: held('waiting'), answer: 'yes' },
      { situation: 'Yes, cut off after a change was begun', reply: 'interrupted' as const, change: held('started'), answer: 'yes' },
      { situation: 'No', reply: 'done' as const, change: held('declined'), answer: 'no' },
      { situation: 'stopped before anyone answered it, which declines its changes', reply: 'stopped' as const, change: held('declined'), answer: 'no' },
      { situation: 'Yes, failing before a change was begun', reply: 'failed' as const, change: held('waiting'), answer: 'yes' },
    ])('$situation: $answer', ({ reply, change, answer }) => {
      expect(cardOf({ id: 'r1', status: reply }, [change]).answer).toBe(answer);
    });
  });

  describe('a list of new Items is drawn from the Items it held, each with its own state (issue 2410)', () => {
    const proposal = { description: null, nextAction: null, priority: null, dueDate: null, workspaceId: 'w1', panelId: null };
    const item = (nth: number, status: 'waiting' | 'started' | 'done' | 'refused' | 'declined') => ({
      toolUseId: `l1~${nth}`,
      status,
      card: true,
      shown: { what: 'add' as const, itemId: null, workspaceId: null, title: `Item ${nth}`, fields: [], why: null, proposal },
    });

    it('is told from a change of its own by the id it is saved under', () => {
      expect([listOwnerOf('l1~12'), listOwnerOf('toolu_01Abc')]).toEqual(['l1', null]);
    });

    it.each([
      { situation: 'waiting at it', reply: 'waiting' as const, items: ['waiting', 'waiting'] as const, answer: 'waiting', states: ['asked', 'asked'] },
      { situation: 'Add pressed, the Items being added', reply: 'running' as const, items: ['done', 'started', 'waiting'] as const, answer: 'yes', states: ['done', 'making', 'asked'] },
      { situation: 'stopped halfway: the rest can be added again', reply: 'stopped' as const, items: ['done', 'waiting'] as const, answer: 'waiting', states: ['done', 'asked'] },
      { situation: 'cut off while one was being added', reply: 'interrupted' as const, items: ['done', 'started'] as const, answer: 'yes', states: ['done', 'unknown'] },
      { situation: 'added, one left out', reply: 'done' as const, items: ['done', 'declined', 'refused'] as const, answer: 'yes', states: ['done', 'declined', 'refused'] },
      { situation: 'cancelled', reply: 'done' as const, items: ['declined', 'declined'] as const, answer: 'no', states: ['declined', 'declined'] },
    ])('$situation: $answer', ({ reply, items, answer, states }) => {
      const part = listOf({ status: reply }, 'l1', items.map((status, at) => item(at + 1, status)));

      expect(part).toMatchObject({ kind: 'list', id: 'l1', answer });
      expect(part.items.map((one) => one.state)).toEqual(states);
    });

    it('stands where the call that proposed it stood, apart from the card a change asks for', () => {
      const saved: SavedReply = { id: 'r1', position: 1, status: 'waiting', reason: null, startedAt: 'x', settledAt: null };

      const shown = shownReply(saved, [
        { replyPosition: 1, role: 'person', content: [{ type: 'text', text: 'Notes' }] },
        { replyPosition: 1, role: 'assistant', content: [{ type: 'text', text: 'Here they are.' }, { type: 'tool_use', id: 'l1', name: 'review_new_items', input: {} }] },
      ], [item(1, 'waiting'), item(2, 'waiting')]);

      expect(shown.parts.map((part) => part.kind)).toEqual(['words', 'list']);
      expect(shown.parts[1]).toMatchObject({ id: 'l1', items: [{ id: 'l1~1', title: 'Item 1' }, { id: 'l1~2', title: 'Item 2' }] });
    });
  });

  describe('where a reply began is what its tools mean by the open Dashboard', () => {
    it('as the message of that reply said, the latest of them', () => {
      const at = (dashboard: string): SaidMessage => ({ replyPosition: 2, role: 'person', content: [{ type: 'where', where: { dashboard } as never }] });
      expect(whereOf([at('Old'), at('New'), { replyPosition: 3, role: 'person', content: [{ type: 'where', where: { dashboard: 'Later' } as never }] }], 2)).toMatchObject({ dashboard: 'New' });
      expect(whereOf([], 2)).toBeNull();
    });
  });

  describe('what one reply looks up has an end, however long the Items are', () => {
    const found = (characters: number) => ({ text: 'x'.repeat(characters), failed: false });

    it('gives a lookup whole up to its most, cuts a longer one short and says so, and gives nothing once the reply has had its share', () => {
      expect(fitted(found(LOOKUP_CHARACTERS), 300_000)).toEqual(found(LOOKUP_CHARACTERS));

      const cut = fitted(found(LOOKUP_CHARACTERS + 1), 300_000);
      expect(cut.text).toMatch(/^x{100000}\n\(Cut short here/);
      expect(fitted(found(50), 20).text).toMatch(/^x{20}\n\(Cut short here/);
      expect(fitted({ text: '🙂🙂', failed: false }, 3).text).toMatch(/^🙂\n/u);
      expect(fitted(found(50), 0)).toMatchObject({ failed: true, text: expect.stringContaining('Answer from what you have') });
    });
  });

  describe('an answer that was stopped counts as about what Claude had written by then', () => {
    it.each([
      { situation: 'nothing heard after 10 seconds', heard: '', ms: 10_000, tokens: 1_000 },
      { situation: 'more heard than the time says', heard: 'x'.repeat(900), ms: 1_000, tokens: 300 },
      { situation: 'longer than an answer may take', heard: '', ms: 600_000, tokens: 8_000 },
    ])('$situation: $tokens tokens', ({ heard, ms, tokens }) => {
      expect(tokensOutWhenStopped(heard, ms, 8_000)).toBe(tokens);
    });
  });

  describe('a picture or a PDF counts as Claude reads it, not by its bytes (issue 2411)', () => {
    const withFile = (position: number, size: number, contentType = 'application/pdf'): SaidMessage => ({
      replyPosition: position,
      role: 'person',
      content: [{ type: 'file', name: `${position}.pdf`, contentType, size }],
    });

    it('counts a picture as the most one costs, a PDF by its pages, and one whose pages are not known by its size, 3,000 at least', () => {
      expect([tokensInFile('image/png', 10), tokensInFile('image/jpeg', 3_000_000)]).toEqual([PICTURE_TOKENS, PICTURE_TOKENS]);
      expect([tokensInFile('application/pdf', 1_000), tokensInFile('application/pdf', 200_000)]).toEqual([3_000, 10_000]);
      // A scan of 3 pages is large and reads little; 300 pages of text are small and read a lot.
      expect([tokensInFile('application/pdf', 9_000_000, 3), tokensInFile('application/pdf', 900_000, 300)]).toEqual([3 * PDF_PAGE_TOKENS, 300 * PDF_PAGE_TOKENS]);
    });

    it('counts a call without the base64 of its files, a PDF by its pages where its part knows them', () => {
      const data = 'A'.repeat(4_000_000);
      const sent = [{ role: 'user', content: [{ type: 'text', text: 'What is this?' }, { type: 'image', source: { type: 'base64', media_type: 'image/png', data } }] }];
      expect(tokensSent(sent)).toBeLessThan(PICTURE_TOKENS + 100);
      expect(tokensSent(sent)).toBeGreaterThanOrEqual(PICTURE_TOKENS);

      const pdf = 'B'.repeat(40_000);
      const withPdf = [{ role: 'user', content: [{ type: 'document', source: { type: 'base64', media_type: 'application/pdf', data: pdf } }] }];
      const part = { type: 'file' as const, name: 'long.pdf', contentType: 'application/pdf', size: 30_000, pages: 200, data: pdf };
      expect(tokensSent(withPdf, [part])).toBeGreaterThanOrEqual(200 * PDF_PAGE_TOKENS);
      expect(tokensSent(withPdf)).toBeLessThan(3_100);
    });

    it("sends the newest message's files whole, and earlier ones newest first while they fit", () => {
      const mb = 1024 * 1024;
      const said = [withFile(1, 2 * mb), withFile(2, 5 * mb), withFile(3, 3 * mb), withFile(4, 4 * mb)];
      // The newest 4 MB, then 3 MB, then 5 MB would pass 10 MB, and 2 MB still fits.
      expect([...filesToSend(said)].sort()).toEqual(['0:0', '2:0', '3:0']);
    });

    it('sends the files of earlier messages no more after Claude refused a call, naming them instead', () => {
      const sent = (position: number): SaidMessage => ({ ...withFile(position, 100), content: [{ type: 'file', name: `${position}.pdf`, contentType: 'application/pdf', size: 100, data: 'JVBE' }] });
      const said = [sent(1), { replyPosition: 1, role: 'assistant' as const, content: [{ type: 'text' as const, text: 'Read it.' }] }, sent(2)];

      const without = withoutEarlierFiles(said);
      expect(without.map((message) => message.content[0])).toEqual([
        { type: 'file', name: '1.pdf', contentType: 'application/pdf', size: 100, unsent: 'too-large' },
        { type: 'text', text: 'Read it.' },
        { type: 'file', name: '2.pdf', contentType: 'application/pdf', size: 100, data: 'JVBE' },
      ]);
      // Nothing earlier to leave out: the call is not worth making again.
      expect(withoutEarlierFiles(without)).toBe(without);
    });
  });

  describe('a call is made only where what it reads fits what is left of the day', () => {
    it('refuses a call that needs more than is left, and any call once the dollar is spent', () => {
      expect([affords(0, 0.9), affords(0.5, 0.5), affords(0.5, 0.51), affords(0.99, 0.02)]).toEqual([true, true, false, false]);
      expect([affords(1, 0), affords(1.2, 0)]).toEqual([false, false]);
    });
  });

  describe('what the assistant may spend starts over with each UTC day', () => {
    it('adds up inside a day and is nothing in the next', () => {
      const morning = spentAlso('2026-12-17T08:00:00.000Z', 0.4, undefined);
      const evening = spentAlso('2026-12-17T23:59:59.000Z', 0.3, morning);
      expect(spentOn('2026-12-17T23:59:59.000Z', evening)).toBeCloseTo(0.7);
      expect(spentOn('2026-12-18T00:00:00.000Z', evening)).toBe(0);
      expect(spentAlso('2026-12-18T00:00:00.000Z', 0.1, evening)).toEqual({ day: '2026-12-18', dollars: 0.1 });
    });
  });
});
