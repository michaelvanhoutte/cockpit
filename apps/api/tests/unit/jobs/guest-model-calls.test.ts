import { describe, expect, it, vi } from 'vitest';
import { GUEST_ACCOUNT_NAME } from '../../../src/accounts/new-user.js';
import { GUEST_CALLS_SPENT, GUEST_COUNT_UNREADABLE, admitCall } from '../../../src/jobs/guest-model-calls.js';
import type { Env } from '../../../src/env.js';

/**
 * L1: who is asked before a call to the model, what an answer that never comes
 * means, and that a call which fails is given back. The count itself is
 * tests/unit/accounts/call-window.test.ts's; that it is kept across a reset and
 * spent by the real paths is tests/integration/http/guest-model-calls.test.ts.
 */

const env = {} as Env;
const store = (arrived: () => Promise<'admitted' | 'refused'>, failed = vi.fn(async () => 'refunded' as const)) => ({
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
    it('gives it back when the call throws, and still throws', async () => {
      const failed = vi.fn(async () => 'refunded' as const);
      const answer = await admitCall(env, GUEST_ACCOUNT_NAME, store(async () => 'admitted', failed));

      await expect(answer.admitted && answer.run(async () => Promise.reject(new Error('overloaded')))).rejects.toThrow('overloaded');
      expect(failed).toHaveBeenCalledTimes(1);
    });

    it('keeps it spent when the call answers', async () => {
      const failed = vi.fn(async () => 'refunded' as const);
      const answer = await admitCall(env, GUEST_ACCOUNT_NAME, store(async () => 'admitted', failed));

      expect(answer.admitted && (await answer.run(async () => 'an answer'))).toBe('an answer');
      expect(failed).not.toHaveBeenCalled();
    });
  });
});
