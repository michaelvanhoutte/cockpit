import { afterEach, describe, expect, it, vi } from 'vitest';
import { ClaudeAiService } from '../../../src/ai/index.js';

/**
 * L1: which model one of the reading digest's two calls is made to, with Claude faked at the network. `pnpm digest:proof` asks the
 * other model with the prompt's own words; the digest itself never names one. What the answers are made of is
 * tests/unit/ai/digest-answers.test.ts's.
 */

let sent: { model: string; output_config: Record<string, unknown>; system: { text: string }[] }[];

function claudeAnswers(): void {
  sent = [];
  vi.stubGlobal('fetch', async (_: unknown, init: RequestInit) => {
    sent.push(JSON.parse(init.body as string));
    const message = { id: 'm', type: 'message', role: 'assistant', model: 'any', content: [{ type: 'text', text: '{"stories":[]}' }], stop_reason: 'end_turn', usage: { input_tokens: 10, output_tokens: 5 } };
    return new Response(JSON.stringify(message), { headers: { 'content-type': 'application/json' } });
  });
}

afterEach(() => vi.unstubAllGlobals());

const service = () => new ClaudeAiService('a-test-key', undefined, undefined, async () => {});
const A_NEWSLETTER = { name: 'The Weekly Sample', subject: 'Issue 1', text: 'A story [1]', links: ['https://news.example/a'] };
const A_BRIEF = { wants: 'agents', atMost: 2, outsideAtMost: 1, categories: [], earlier: 0, liked: [], disliked: [], stories: [{ title: 'A story', summary: 'About it' }] };
const A_CALL = { accountName: 'a', itemId: null, triggeredBy: 'reading-digest' } as const;

describe('Reading digest', () => {
  describe('a call may be asked of another model than the digest uses, with the same words', () => {
    it('splits with Haiku 5.5 unless another model is named, and then with that one and the same instructions', async () => {
      claudeAnswers();

      await service().splitNewsletter(A_NEWSLETTER, A_CALL);
      await service().splitNewsletter(A_NEWSLETTER, A_CALL, 'claude-sonnet-5-5');

      expect(sent.map((one) => one.model)).toEqual(['claude-haiku-5-5', 'claude-sonnet-5-5']);
      expect(sent[1]!.system[0]!.text).toBe(sent[0]!.system[0]!.text);
    });

    it('chooses with Sonnet 5.5 at low effort, and with Haiku 5.5 with no effort, which Haiku may refuse', async () => {
      claudeAnswers();

      await service().chooseStories(A_BRIEF, A_CALL);
      await service().chooseStories(A_BRIEF, A_CALL, 'claude-haiku-5-5');

      expect(sent.map((one) => one.model)).toEqual(['claude-sonnet-5-5', 'claude-haiku-5-5']);
      expect(sent.map((one) => one.output_config.effort)).toEqual(['low', undefined]);
      expect(sent[1]!.system[0]!.text).toBe(sent[0]!.system[0]!.text);
    });
  });
});
