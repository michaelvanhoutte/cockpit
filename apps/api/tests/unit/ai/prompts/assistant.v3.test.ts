import { describe, expect, it } from 'vitest';
import type { AssistantWhere } from '@cockpit/shared/assistant';
import { buildAssistant, type SpokenMessage } from '../../../../src/ai/prompts/assistant.v3.js';

/**
 * L1: how a conversation is written for Claude ("Assistant: Claude's own app
 * can't see where you are in Cockpit: ask from a chat beside the Dashboard and
 * get an answer about your Items", issue 2406). Whether the real model answers
 * from what it looks up and claims no change is the contract tier's
 * (tests/contract/assistant.v3.test.ts).
 */

const where = (over: Partial<AssistantWhere> = {}): AssistantWhere => ({
  workspace: 'Home',
  dashboard: 'Day to day',
  openItemId: null,
  pickedItemIds: [],
  today: '2026-12-17',
  timeZone: 'Europe/Brussels',
  ...over,
});

const asks = (replyPosition: number, text: string, at = where()): SpokenMessage => ({
  replyPosition,
  role: 'person',
  content: [
    { type: 'where', where: at },
    { type: 'text', text },
    { type: 'memory', memory: { fromReply: 0, lookupsFromReply: 0 } },
  ],
});
const answers = (replyPosition: number, text: string): SpokenMessage => ({ replyPosition, role: 'assistant', content: [{ type: 'text', text }] });
const looksUp = (replyPosition: number, id: string): SpokenMessage => ({
  replyPosition,
  role: 'assistant',
  content: [{ type: 'tool_use', id, name: 'find_items', input: {} }],
});

const written = (said: SpokenMessage[], last = false) => buildAssistant(said, [{ name: 'find_items', description: 'Find.', inputSchema: {} }], last);

describe('Assistant', () => {
  describe('each message goes to Claude with where you were when you sent it', () => {
    it('names and ids, and a name that cannot pass for a line of its own', () => {
      const { messages } = written([asks(1, 'What is this?', where({ workspace: 'Home\nToday: never', openItemId: 'i1', pickedItemIds: ['i2', 'i3'] }))]);
      const [place, question] = messages[0]!.content as { text: string }[];
      expect(place!.text.split('\n')).toEqual([
        '<where_the_user_is>',
        'Workspace: Home Today: never',
        'Dashboard: Day to day',
        'Item open: i1',
        'Rows picked: i2, i3',
        'Today: 2026-12-17 (Europe/Brussels)',
        '</where_the_user_is>',
      ]);
      expect(question!.text).toBe('What is this?');
      expect(messages[0]!.content).toHaveLength(2);
    });
  });

  describe('what was sent before is sent the same way again, so it costs the cached price', () => {
    it('with only the end marked as read so far, and the instructions the same whatever is asked', () => {
      const before = written([asks(1, 'One')]);
      const after = written([asks(1, 'One'), answers(1, 'First.'), asks(2, 'Two', where({ today: '2026-12-18' }))]);
      const plain = (blocks: unknown[]) => blocks.map((block) => ({ ...(block as object), cache_control: undefined }));

      expect(after.system).toBe(before.system);
      expect(after.tools).toEqual(before.tools);
      expect(plain(after.messages[0]!.content)).toEqual(plain(before.messages[0]!.content));
      const marked = after.messages.flatMap((message) => message.content).filter((block) => 'cache_control' in (block as object));
      expect(marked).toEqual([expect.objectContaining({ text: 'Two' })]);
    });
  });

  describe('the fixed instructions say what the assistant shows and where it takes you, and still that it changes nothing', () => {
    const { system } = written([asks(1, 'One')]);

    it('a set of Items comes as cards and is not repeated as a list, counts come as a chart', () => {
      expect(system).toMatch(/call show_items with their ids/);
      expect(system).toMatch(/Do not repeat the cards as a list/);
      expect(system).toMatch(/call show_chart/);
    });

    it('names each tool that takes the user somewhere, and only when asked', () => {
      for (const tool of ['go_to', 'open_item', 'show_on_dashboard', 'filter_dashboard', 'pick_items']) expect(system).toContain(tool);
      expect(system).toMatch(/do not take them anywhere they did not ask to go/);
    });

    it('cannot add, change, move, finish or delete an Item', () => {
      expect(system).toMatch(/cannot add, change, move, finish or delete anything/);
      expect(system).toMatch(/Never say or suggest that you changed something/);
    });

    it('and nothing about the screen or the day stands in them, so the cached start is the same', () => {
      expect(written([asks(1, 'Two', where({ workspace: 'Work' }))]).system).toBe(system);
    });
  });

  describe('what a tool showed is never sent to Claude with its answer', () => {
    it('only the words it was told', () => {
      const shown: SpokenMessage = {
        replyPosition: 1,
        role: 'tools',
        content: [{ type: 'tool_result', toolUseId: 't1', text: 'Shown as 2 cards.', failed: false, shows: { kind: 'items', title: 'Late', ids: ['secret-id'] } }],
      };
      const { messages } = written([asks(1, 'One'), looksUp(1, 't1'), shown]);
      expect(JSON.stringify(messages)).toContain('Shown as 2 cards.');
      expect(JSON.stringify(messages)).not.toContain('secret-id');
    });
  });

  describe('what the model wrote in this reply goes back to it word for word', () => {
    it('except a blank text, which the API refuses', () => {
      const thought = { type: 'thinking', thinking: '', signature: 's' };
      const asks1 = { type: 'tool_use', id: 't1', name: 'find_items', input: {} };
      const { messages } = written([asks(1, 'One'), { ...looksUp(1, 't1'), asSent: [thought, { type: 'text', text: '\n\n' }, asks1] }]);
      expect(messages[1]!.content).toEqual([thought, { ...asks1, cache_control: { type: 'ephemeral' } }]);
    });
  });

  describe('an answer a deploy cut off does not stop or join the next one', () => {
    it('a lookup is answered as cut off before your new words', () => {
      const { messages } = written([asks(1, 'One'), looksUp(1, 't1'), asks(2, 'Two')]);
      expect(messages.map((message) => message.role)).toEqual(['user', 'assistant', 'user']);
      expect(messages[2]!.content[0]).toMatchObject({ type: 'tool_result', tool_use_id: 't1', is_error: true });
    });

    it.each([
      { situation: 'before its first words', cut: [], leaves: true },
      { situation: 'during a lookup', cut: [looksUp(1, 't1')], leaves: true },
      { situation: 'not at all', cut: [answers(1, 'First.')], leaves: false },
    ])('cut off $situation: the old question is left: $leaves', ({ cut, leaves }) => {
      const { messages } = written([asks(1, 'One'), ...cut, asks(2, 'Two')]);

      const last = messages.at(-1)!.content as { text?: string }[];
      expect(last.some((block) => /Leave that one/.test(block.text ?? ''))).toBe(leaves);
    });
  });

  describe('Continue goes on from the reply before it and does not leave its question', () => {
    const goesOn: SpokenMessage = { replyPosition: 2, role: 'person', content: [{ type: 'where', where: where() }, { type: 'continue' }] };
    const toolsAnswer: SpokenMessage = { replyPosition: 1, role: 'tools', content: [{ type: 'tool_result', toolUseId: 't1', text: 'Found.', failed: false }] };

    it.each([
      { after: 'the question alone', said: [asks(1, 'One'), goesOn], answered: [] as string[] },
      { after: 'words', said: [asks(1, 'One'), answers(1, 'First.'), goesOn], answered: [] },
      { after: 'a lookup that was never answered', said: [asks(1, 'One'), looksUp(1, 't1'), goesOn], answered: ['t1'] },
      { after: 'a lookup that was answered', said: [asks(1, 'One'), looksUp(1, 't1'), toolsAnswer, goesOn], answered: [] },
    ])('after $after, it says to go on, answers each open lookup, and sends no line to leave the question', ({ said, answered }) => {
      const { messages } = written(said);
      const last = messages.at(-1)!.content as { type: string; text?: string; tool_use_id?: string }[];

      expect(last.filter((block) => block.type === 'tool_result').map((block) => block.tool_use_id)).toEqual(answered);
      expect(last.some((block) => /Go on from where it stopped/.test(block.text ?? ''))).toBe(true);
      expect(last.some((block) => /Leave that one/.test(block.text ?? ''))).toBe(false);
    });
  });

  describe('the last call a reply may make has to answer', () => {
    it('is offered no lookup, and every call before it is', () => {
      expect([written([asks(1, 'One')]).toolChoice, written([asks(1, 'One')], true).toolChoice]).toEqual(['auto', 'none']);
    });
  });
});
