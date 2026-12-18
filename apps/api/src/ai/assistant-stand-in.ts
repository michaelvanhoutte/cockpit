import type { AssistantAi, AssistantAnswer } from './assistant-ai.js';

/** What the stand-in does as asked, so the browser test drives a change through for real: `Rename "old" to "new"`. */
const RENAME = /^Rename "(.+)" to "(.+)"$/;

/**
 * The assistant's answers on the browser tests' stack (`ASSISTANT_STAND_IN`), in
 * place of Claude, as `standInReply` is for a drafted email: that stack has no
 * key on purpose. It looks one thing up and then answers with the question and
 * what the lookup began with, a few words at a time, so the lookup, the stream
 * and the saved conversation are driven for real. Asked to rename an Item, it
 * finds it and changes its title. What the real model answers is the contract
 * tier's question (tests/contract/assistant.v6.test.ts).
 */
export const standInAssistant: AssistantAi = {
  async answer({ said, heard, signal }): Promise<AssistantAnswer> {
    const newest = said.at(-1);
    const question = said.findLast((message) => message.role === 'person');
    const asked = question?.content.some((part) => part.type === 'continue') ? 'to go on' : (question?.content.find((part) => part.type === 'text')?.text ?? '');
    const rename = RENAME.exec(asked);
    if (newest?.role === 'person') {
      return { content: [{ type: 'tool_use', id: `lookup-${newest.replyPosition}`, name: 'find_items', input: rename ? { text: rename[1] } : {} }], asSent: [], ended: 'lookups' };
    }
    const found = newest?.content.find((part) => part.type === 'tool_result')?.text ?? '';
    const itemId = /[?&]item=([0-9a-f-]{36})/.exec(found)?.[1];
    const changed = said.some((message) => message.replyPosition === newest?.replyPosition && message.content.some((part) => part.type === 'tool_use' && part.name === 'update_item'));
    if (rename && itemId && !changed) {
      return { content: [{ type: 'tool_use', id: `change-${newest!.replyPosition}`, name: 'update_item', input: { id: itemId, title: rename[2] } }], asSent: [], ended: 'lookups' };
    }
    const text = `You asked: **${asked}** (Written by the stand-in, which found: ${found.split('\n')[0]})`;
    for (const word of text.split(/(?<= )/)) {
      await new Promise((resolve) => setTimeout(resolve, 20));
      signal.throwIfAborted();
      heard(0, word);
    }
    return { content: [{ type: 'text', text }], asSent: [{ type: 'text', text }], ended: 'done' };
  },
  /** Nothing is spent on the stand-in. */
  inputDollars: () => 0,
};
