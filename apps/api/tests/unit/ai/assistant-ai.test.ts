import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { ClaudeAiService } from '../../../src/ai/index.js';
import type { AssistantAsk } from '../../../src/ai/assistant-ai.js';

/**
 * L1: how one streamed call to Claude ends when time runs out, with the clock
 * held and Claude faked at the network. What a message makes of the answers is
 * tests/integration/http/assistant.test.ts.
 */

let calls: number;
let costs: number[];
let stop: AbortController;

const asks = (): Promise<unknown> => {
  const ask: AssistantAsk = {
    accountName: 'a',
    said: [{ replyPosition: 1, role: 'person', content: [{ type: 'text', text: 'Hello' }] }],
    tools: [],
    last: false,
    heard: () => {},
    cost: async (dollars) => void costs.push(dollars),
    signal: stop.signal,
  };
  return new ClaudeAiService('a-test-key', undefined, undefined, async () => {}).answer(ask).catch((error: unknown) => error);
};

beforeEach(() => {
  vi.useFakeTimers();
  calls = 0;
  costs = [];
  stop = new AbortController();
});
afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

describe('Assistant', () => {
  describe('a call that runs out of time is paid for and not made again', () => {
    it('counts the thinking of an answer that began and then said nothing for 90 seconds', async () => {
      vi.stubGlobal('fetch', async (_: unknown, init: RequestInit) => {
        calls += 1;
        const message = { id: 'm', type: 'message', role: 'assistant', model: 'claude-sonnet-5-5', content: [], usage: { input_tokens: 0, output_tokens: 1 } };
        const body = new ReadableStream({
          start(to) {
            to.enqueue(new TextEncoder().encode(`event: message_start\ndata: ${JSON.stringify({ type: 'message_start', message })}\n\n`));
            init.signal!.addEventListener('abort', () => to.error(new DOMException('aborted', 'AbortError')));
          },
        });
        return new Response(body, { headers: { 'content-type': 'text/event-stream' } });
      });

      const ended = asks();
      await vi.advanceTimersByTimeAsync(200_000);

      expect(await ended).toMatchObject({ reason: 'unreachable' });
      expect(calls).toBe(1);
      // The most an answer may take, 8,000 tokens at 10 dollars a million.
      expect(costs).toEqual([0.08]);
    });
  });

  describe('a reply that is stopped ends at once', () => {
    it('also while it waits as long as Claude asked', async () => {
      vi.stubGlobal('fetch', async () => {
        calls += 1;
        return new Response('{}', { status: 429, headers: { 'retry-after': '45' } });
      });
      let over = false;
      void asks().then(() => (over = true));
      await vi.advanceTimersByTimeAsync(1_000);
      expect([calls, over]).toEqual([1, false]);

      stop.abort();
      await vi.advanceTimersByTimeAsync(1);

      expect([calls, over]).toEqual([1, true]);
    });
  });
});
