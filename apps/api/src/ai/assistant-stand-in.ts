import type { AssistantAi, AssistantAnswer } from './assistant-ai.js';

/**
 * The assistant's answers on the browser tests' stack (`ASSISTANT_STAND_IN`), in
 * place of Claude, as `standInReply` is for a drafted email: that stack has no
 * key on purpose. It looks one thing up and then answers with the question and
 * what the lookup began with, a few words at a time, so the lookup, the stream
 * and the saved conversation are driven for real. What the real model answers is
 * the contract tier's question (tests/contract/assistant.v3.test.ts).
 */
export const standInAssistant: AssistantAi = {
  async answer({ said, heard, signal }): Promise<AssistantAnswer> {
    const newest = said.at(-1);
    if (newest?.role === 'person') {
      return { content: [{ type: 'tool_use', id: `lookup-${newest.replyPosition}`, name: 'find_items', input: {} }], asSent: [], ended: 'lookups' };
    }
    const question = said.findLast((message) => message.role === 'person');
    const asked = question?.content.some((part) => part.type === 'continue') ? 'to go on' : (question?.content.find((part) => part.type === 'text')?.text ?? '');
    const found = newest?.content.find((part) => part.type === 'tool_result')?.text.split('\n')[0] ?? '';
    const text = `You asked: **${asked}** (Written by the stand-in, which found: ${found})`;
    for (const word of text.split(/(?<= )/)) {
      await new Promise((resolve) => setTimeout(resolve, 20));
      signal.throwIfAborted();
      heard(0, word);
    }
    return { content: [{ type: 'text', text }], asSent: [{ type: 'text', text }], ended: 'done' };
  },
};
