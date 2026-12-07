import { beforeEach, describe, expect, it, vi } from 'vitest';
import { act, render, screen } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { ACCOUNT_WIDE, GUEST_USER_ID, type SettledGuide } from '@cockpit/shared';
import ConnectMailOffer from '../../../src/components/ConnectMailOffer';
import { ConnectionHistoryOpener } from '../../../src/settingsOpener';
import { forgetHintsSettledInThisTab } from '../../../src/tour/useHint';

const held = vi.hoisted(() => ({
  userId: 'u-1',
  guides: [] as SettledGuide[] | undefined,
  checkable: [] as unknown[] | undefined,
  desk: true,
  send: vi.fn(),
}));

vi.mock('../../../src/api/queries', () => ({
  meQuery: { queryKey: ['me'], queryFn: async () => ({ user: { id: held.userId } }) },
  useSendCommand: () => held.send,
}));
vi.mock('../../../src/api/useSnapshot', () => ({
  useSnapshot: () => ({ data: { guides: held.guides, checkable: held.checkable, mailboxes: held.checkable } }),
}));

/**
 * F1: what the offer to connect mail sends and opens ("Getting started: someone who said Not now to connecting mail is
 * never offered it again…", issue 2205). When the Inbox draws it is tests/unit/components/InboxPanel.test.tsx's, who is due a hint is
 * tests/unit/tour/useHint.test.tsx's, and the way through to a connected mailbox is tests/e2e/connect-mail-offer.test.ts.
 */
const opened = vi.fn();

function offered() {
  const queries = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return render(
    <QueryClientProvider client={queries}>
      <ConnectionHistoryOpener.Provider value={opened}>
        <ConnectMailOffer workspaceId="ws" />
      </ConnectionHistoryOpener.Provider>
    </QueryClientProvider>,
  );
}

const theReadsLand = () => act(async () => void (await new Promise((resolve) => setTimeout(resolve, 30))));
const note = () => screen.queryByRole('note', { name: 'Connect mail' });

const guide = (name: string, how = 'skipped'): SettledGuide => ({ name, how, settledAt: '2026-12-01T09:00:00.000Z' });

beforeEach(() => {
  held.userId = 'u-1';
  held.guides = [{ name: 'core', how: 'skipped', settledAt: '2026-12-01T09:00:00.000Z' }];
  held.checkable = [];
  held.desk = true;
  vi.stubGlobal('matchMedia', (query: string) => ({ matches: held.desk, media: query, addEventListener: () => {}, removeEventListener: () => {} }));
  held.send.mockReset();
  held.send.mockResolvedValue({});
  opened.mockReset();
  forgetHintsSettledInThisTab();
  localStorage.clear();
});

describe('Onboarding', () => {
  describe('the offer to connect mail is closed or used, and settles either way', () => {
    it('Not now removes it at once and sends settle_guide seen for the account', async () => {
      offered();
      await theReadsLand();
      expect(note()).not.toBeNull();

      await act(async () => screen.getByRole('button', { name: 'Not now' }).click());

      expect(note()).toBeNull();
      expect(opened).not.toHaveBeenCalled();
      expect(held.send).toHaveBeenCalledTimes(1);
      expect(held.send).toHaveBeenCalledWith({
        name: 'settle_guide',
        payload: expect.objectContaining({ workspaceId: ACCOUNT_WIDE, name: 'connect-mail', how: 'seen' }),
      });
    });

    it('Connect mail opens Connections and sends settle_guide seen', async () => {
      offered();
      await theReadsLand();

      await act(async () => screen.getByRole('button', { name: 'Connect mail' }).click());

      expect(opened).toHaveBeenCalledTimes(1);
      expect(note()).toBeNull();
      expect(held.send).toHaveBeenCalledWith({
        name: 'settle_guide',
        payload: expect.objectContaining({ name: 'connect-mail', how: 'seen' }),
      });
    });

    it.each([
      { situation: 'the tour skipped', guides: [guide('core', 'skipped')], user: 'u-1', shown: true },
      { situation: 'the tour finished with Not now', guides: [guide('core', 'finished')], user: 'u-1', shown: true },
      { situation: 'the tour still running (no core guide settled)', guides: [], user: 'u-1', shown: false },
      { situation: 'an account that was here before guides', guides: [guide('core', 'existing')], user: 'u-1', shown: false },
      { situation: 'connect-mail already settled', guides: [guide('core'), guide('connect-mail', 'seen')], user: 'u-1', shown: false },
      { situation: 'the shared guest, who connects nothing', guides: [guide('core')], user: GUEST_USER_ID, shown: false },
      { situation: 'a copy that does not list guides', guides: undefined, user: 'u-1', shown: false },
      { situation: 'a connection exists', guides: [guide('core')], user: 'u-1', shown: false, checkable: [{ sourceAccountId: 'sa-1' }] },
      { situation: 'a copy that does not list connections', guides: [guide('core')], user: 'u-1', shown: false, checkable: undefined },
      { situation: 'a phone, which connects mail in its tour', guides: [guide('core')], user: 'u-1', shown: false, desk: false },
    ] as { situation: string; guides: SettledGuide[] | undefined; user: string; shown: boolean; checkable?: unknown[] | undefined; desk?: boolean }[])('is drawn only at a desk, with nothing connected, for an account that has settled the tour: $situation', async ({ guides, user, shown, ...rest }) => {
      held.guides = guides;
      if ('checkable' in rest) held.checkable = rest.checkable;
      if (rest.desk !== undefined) held.desk = rest.desk;
      held.userId = user;
      offered();
      await theReadsLand();

      expect(note() !== null).toBe(shown);
    });
  });
});
