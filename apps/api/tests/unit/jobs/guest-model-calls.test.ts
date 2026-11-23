import Anthropic from '@anthropic-ai/sdk';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { GUEST_ACCOUNT_NAME } from '../../../src/accounts/new-user.js';
import { GUEST_CALLS_SPENT, GUEST_COUNT_UNREADABLE, NEVER_GIVEN_BACK, admitCall } from '../../../src/jobs/guest-model-calls.js';
import type { Env } from '../../../src/env.js';

/**
 * L1: who is asked before a call to the model, what an answer that never comes
 * means, and that a call which fails is given back. The count itself is
 * tests/unit/accounts/call-window.test.ts's; that it is kept across a reset and
 * spent by the real paths is tests/integration/http/guest-model-calls.test.ts.
 */

const env = {} as Env;

afterEach(() => vi.restoreAllMocks());
const store = (arrived: () => Promise<'admitted' | 'refused'>, failed = vi.fn(async (_at: string) => 'refunded' as const)) => ({
  guestModelCallArrived: arrived,
  guestModelCallFailed: failed,
});

describe('Capture', () => {
  describe('the guest account is asked before each call to the model, and a signed-in account never is', () => {
    it.each([
      { situation: 'the guest while the day has calls left', arrived: async () => 'admitted' as const, admitted: true, why: undefined },
      { situation: 'the guest once the day is spent', arrived: async () => 'refused' as const, admitted: false, why: GUEST_CALLS_SPENT },
      {
        situation: 'the guest whose store cannot be reached, which is recorded as that and not as a spent day',
        arrived: async (): Promise<'admitted'> => {
          throw new Error('the store is not answering');
        },
        admitted: false,
        why: GUEST_COUNT_UNREADABLE,
      },
    ])('$situation', async ({ arrived, admitted, why }) => {
      vi.spyOn(console, 'error').mockImplementation(() => {});

      const answer = await admitCall(env, GUEST_ACCOUNT_NAME, store(arrived));

      expect(answer.admitted).toBe(admitted);
      if (!answer.admitted) expect(answer.why).toBe(why);
    });

    it('answers yes for a signed-in account without asking anybody', async () => {
      const arrived = vi.fn();

      expect((await admitCall(env, 'tenant-default', store(arrived))).admitted).toBe(true);
      expect(arrived).not.toHaveBeenCalled();
    });
  });

  describe('a call that fails is given back to the guest’s day, and one that answers is not', () => {
    it.each([
      { situation: 'the model is overloaded (529)', error: Anthropic.APIError.generate(529, undefined, 'Overloaded', new Headers()), given: true },
      { situation: 'the model rate-limits it (429)', error: Anthropic.APIError.generate(429, undefined, 'Slow down', new Headers()), given: true },
      { situation: 'the model rejects the request (400)', error: Anthropic.APIError.generate(400, undefined, 'Bad request', new Headers()), given: true },
      { situation: 'the call times out, when it may have been billed', error: new Anthropic.APIConnectionTimeoutError(), given: false },
      { situation: 'the connection is lost', error: new Anthropic.APIConnectionError({ message: 'reset' }), given: false },
      { situation: 'the call is aborted at its own cut-off', error: new DOMException('The operation was aborted.', 'AbortError'), given: false },
      { situation: 'something else throws', error: new Error('boom'), given: false },
    ])('is given back only where the API refused it before work: $situation', async ({ error, given }) => {
      const failed = vi.fn(async () => 'refunded' as const);
      const answer = await admitCall(env, GUEST_ACCOUNT_NAME, store(async () => 'admitted', failed));

      await expect(answer.admitted && answer.run(async () => Promise.reject(error))).rejects.toBe(error);
      expect(failed).toHaveBeenCalledTimes(given ? 1 : 0);
    });

    it('is never given back where the caller says the failure says nothing of billing', async () => {
      const failed = vi.fn(async () => 'refunded' as const);
      const answer = await admitCall(env, GUEST_ACCOUNT_NAME, store(async () => 'admitted', failed));
      const overloaded = Anthropic.APIError.generate(529, undefined, 'Overloaded', new Headers());

      await expect(answer.admitted && answer.run(async () => Promise.reject(overloaded), NEVER_GIVEN_BACK)).rejects.toBe(overloaded);
      expect(failed).not.toHaveBeenCalled();
    });

    it('gives it back for the day it was admitted on, whatever time the failure comes', async () => {
      const failed = vi.fn(async (_at: string) => 'refunded' as const);
      vi.useFakeTimers({ toFake: ['Date'] });
      vi.setSystemTime(new Date('2026-11-23T23:59:59.000Z'));
      const answer = await admitCall(env, GUEST_ACCOUNT_NAME, store(async () => 'admitted', failed));
      vi.setSystemTime(new Date('2026-11-24T00:00:05.000Z'));

      await expect(answer.admitted && answer.run(async () => Promise.reject(Anthropic.APIError.generate(529, undefined, 'x', new Headers())))).rejects.toThrow();
      vi.useRealTimers();

      expect(failed.mock.calls[0]![0].slice(0, 10)).toBe('2026-11-23');
    });

    it('keeps it spent when the call answers', async () => {
      const failed = vi.fn(async () => 'refunded' as const);
      const answer = await admitCall(env, GUEST_ACCOUNT_NAME, store(async () => 'admitted', failed));

      expect(answer.admitted && (await answer.run(async () => 'an answer'))).toBe('an answer');
      expect(failed).not.toHaveBeenCalled();
    });
  });
});
