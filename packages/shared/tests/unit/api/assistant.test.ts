import { describe, expect, it } from 'vitest';
import { continuationOf, isContinuation, replyAfter, type AssistantReply } from '../../../src/api/assistant.js';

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
  });
});
