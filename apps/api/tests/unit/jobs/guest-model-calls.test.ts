import { describe, expect, it, vi } from 'vitest';
import { GUEST_ACCOUNT_NAME } from '../../../src/accounts/new-user.js';
import { mayCallTheModel } from '../../../src/jobs/guest-model-calls.js';
import type { Env } from '../../../src/env.js';

/**
 * L1: who is asked before a call to the model, and what an answer that never
 * comes means. The count itself is tests/unit/accounts/call-window.test.ts's;
 * that it is kept across a reset and spent by the real paths is
 * tests/integration/http/guest-model-calls.test.ts.
 */

const env = {} as Env;

describe('Capture', () => {
  describe('the guest account is asked before each call to the model, and a signed-in account never is', () => {
    it.each([
      { situation: 'the guest while the day has calls left', answers: async () => 'admitted' as const, expected: true },
      { situation: 'the guest once the day is spent', answers: async () => 'refused' as const, expected: false },
      {
        situation: "the guest whose store cannot be reached, which spends nothing nobody counted",
        answers: async (): Promise<'admitted'> => {
          throw new Error('the store is not answering');
        },
        expected: false,
      },
    ])('$situation', async ({ answers, expected }) => {
      vi.spyOn(console, 'error').mockImplementation(() => {});

      expect(await mayCallTheModel(env, GUEST_ACCOUNT_NAME, { guestModelCallArrived: answers })).toBe(expected);
    });

    it('answers yes for a signed-in account without asking anybody', async () => {
      const asked = vi.fn();

      expect(await mayCallTheModel(env, 'tenant-default', { guestModelCallArrived: asked })).toBe(true);
      expect(asked).not.toHaveBeenCalled();
    });
  });
});
