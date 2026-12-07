import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, render, screen, waitFor } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { ACCOUNT_WIDE, GUEST_USER_ID, type GuideName, type SettledGuide } from '@cockpit/shared';
import { useHint, forgetHintsSettledInThisTab } from '../../../src/tour/useHint';

const held = vi.hoisted(() => ({
  userId: 'u-1',
  guides: [] as SettledGuide[] | undefined,
  send: vi.fn(),
}));

vi.mock('../../../src/api/queries', () => ({
  meQuery: { queryKey: ['me'], queryFn: async () => ({ user: { id: held.userId } }) },
  useSendCommand: () => held.send,
}));
vi.mock('../../../src/api/useSnapshot', () => ({
  useSnapshot: () => ({ data: { guides: held.guides } }),
}));

/**
 * F1/F2: a one-time hint is a settled guide of its own name ("Getting started: a first whiteboard and a
 * first "How did it end?" say nothing about what they are for…", issue 2204): shown to an account that
 * has not settled it and was not here before guides, settled by one send that is not waited on, and kept
 * in the browser for the shared guest account. The screens that draw it are `WhiteboardPage.test.tsx`
 * and `HowDidItEnd.test.tsx`; the one rule is `hints.test.ts`.
 */

function Probe({ name }: { name: GuideName }) {
  const hint = useHint(name, 'ws');
  return (
    <div>
      <span data-testid="shown">{String(hint.shown)}</span>
      <button type="button" onClick={hint.settle}>
        settle
      </button>
    </div>
  );
}

const guide = (name: string, how = 'seen'): SettledGuide => ({ name, how, settledAt: '2026-12-01T09:00:00.000Z' });

function inATab(name: GuideName = 'whiteboard') {
  const queries = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return render(
    <QueryClientProvider client={queries}>
      <Probe name={name} />
    </QueryClientProvider>,
  );
}

/** The account and the Workspace are read from the cache or a resolved promise: a few ticks. */
const theReadsLand = () => act(async () => void (await new Promise((resolve) => setTimeout(resolve, 30))));

const shown = async () => (await screen.findByTestId('shown')).textContent;

beforeEach(() => {
  held.userId = 'u-1';
  held.guides = [];
  held.send.mockReset();
  held.send.mockResolvedValue({});
  forgetHintsSettledInThisTab();
  localStorage.clear();
});
afterEach(() => localStorage.clear());

describe('Onboarding', () => {
  describe('is shown to an account that has not settled it, and was not here before the tour', () => {
    it.each([
      { situation: 'a new account', guides: [], expected: 'true' },
      { situation: 'the hint already settled', guides: [guide('whiteboard')], expected: 'false' },
      { situation: 'another hint settled, not this one', guides: [guide('endings')], expected: 'true' },
      { situation: 'the core guide existing', guides: [guide('core', 'existing')], expected: 'false' },
      { situation: 'the core tour finished', guides: [guide('core', 'finished')], expected: 'true' },
      { situation: 'a copy that does not say', guides: undefined, expected: 'false' },
    ])('$situation', async ({ guides, expected }) => {
      held.guides = guides;
      inATab();

      await theReadsLand();
      expect(await shown()).toBe(expected);
    });
  });

  describe('settles seen on the account, sending once and not waiting', () => {
    it('sends settle_guide seen for the account at once, and keeps showing what is being read', async () => {
      inATab('endings');
      await waitFor(async () => expect(await shown()).toBe('true'));

      await act(async () => screen.getByRole('button', { name: 'settle' }).click());
      await act(async () => screen.getByRole('button', { name: 'settle' }).click());

      expect(held.send).toHaveBeenCalledTimes(1);
      expect(held.send).toHaveBeenCalledWith({
        name: 'settle_guide',
        payload: expect.objectContaining({ workspaceId: ACCOUNT_WIDE, name: 'endings', how: 'seen' }),
      });
      expect(await shown()).toBe('true');
    });

    it('a settle the Worker refuses is dropped: hidden in this tab, shown again on the next load', async () => {
      held.send.mockRejectedValue(new Error('refused'));
      const first = inATab();
      await theReadsLand();
      await act(async () => screen.getByRole('button', { name: 'settle' }).click());
      first.unmount();

      // The same tab, opened again: not shown twice to the one who has read it.
      inATab();
      await theReadsLand();
      expect(await shown()).toBe('false');

      // A reload is a new tab, and the copy still holds no row.
      forgetHintsSettledInThisTab();
      first.unmount();
      document.body.innerHTML = '';
      inATab();
      await theReadsLand();
      expect(await shown()).toBe('true');
    });
  });

  describe('the shared guest account keeps its hints in this browser', () => {
    it('sends nothing, and is not shown the hint again in that browser', async () => {
      held.userId = GUEST_USER_ID;
      const first = inATab();
      await theReadsLand();
      expect(await shown()).toBe('true');

      await act(async () => screen.getByRole('button', { name: 'settle' }).click());
      first.unmount();
      forgetHintsSettledInThisTab();
      inATab();
      await theReadsLand();

      expect(held.send).not.toHaveBeenCalled();
      expect(await shown()).toBe('false');
    });
  });
});
