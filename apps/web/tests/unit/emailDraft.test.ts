import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { Mailbox } from '@cockpit/shared';
import { emailFromItem } from '../../src/emailDraft';
import { askForPoints, aTab } from '../../src/draftAsk';
import { makeTheDraft } from '../../src/emailDraftClick';

vi.mock('../../src/draftAsk', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../../src/draftAsk')>()),
  aTab: vi.fn(),
  askForPoints: vi.fn(),
}));
vi.mock('../../src/emailDraftClick', () => ({ makeTheDraft: vi.fn() }));

/**
 * L1: the click on *Write…* from Capture hands `emailFromItem` the tab its own press opened ("Mail follow-up: an email picked in
 * Capture makes a second Item", issue 2075), which it must use as it is: a tab opened later, after the capture's answer, is one a
 * pop-up blocker may refuse. What the click then asks of the server is tests/unit/components/CaptureNote.test.tsx and
 * apps/api/tests/integration/connectors/drafts-on-the-host.test.ts.
 */
const MAILBOX: Mailbox = { sourceAccountId: 'src-gmail', connectorId: 'gmail', name: 'anna@example.com', claudeDrafts: true };

beforeEach(() => {
  vi.mocked(aTab).mockReset();
  vi.mocked(askForPoints).mockReset();
  vi.mocked(makeTheDraft).mockReset();
  vi.mocked(makeTheDraft).mockResolvedValue(null);
});

describe('Triage', () => {
  describe('Write… from Capture uses the tab its press opened', () => {
    it('points that tab at the draft, opens no other and asks Claude nothing, even where the mailbox can draft with Claude', async () => {
      const tab = { close: vi.fn() } as unknown as Window;

      await emailFromItem(undefined, { workspaceId: 'ws-1', itemId: 'item-1', mailbox: MAILBOX, label: 'New email', tab, madeForIt: true }, vi.fn());

      expect(aTab).not.toHaveBeenCalled();
      expect(askForPoints).not.toHaveBeenCalled();
      expect(vi.mocked(makeTheDraft).mock.calls[0]![1]).toMatchObject({ itemId: 'item-1', madeForIt: true });
      expect(vi.mocked(makeTheDraft).mock.calls[0]![2]).toBe(tab);
      expect(vi.mocked(makeTheDraft).mock.calls[0]![3]).toBeUndefined();
    });

    it('opens its own tab where none was handed over, as Email… does', async () => {
      const tab = { close: vi.fn() } as unknown as Window;
      vi.mocked(aTab).mockReturnValue(tab);

      await emailFromItem(undefined, { workspaceId: 'ws-1', itemId: 'item-2', mailbox: { ...MAILBOX, claudeDrafts: undefined }, label: 'Plan a dinner' }, vi.fn());

      expect(aTab).toHaveBeenCalledTimes(1);
      expect(vi.mocked(makeTheDraft).mock.calls[0]![2]).toBe(tab);
    });

    it('says what went wrong where the draft was not made', async () => {
      vi.mocked(makeTheDraft).mockResolvedValue('“New email”: the mailbox would not make the draft');
      const said = vi.fn();

      await emailFromItem(undefined, { workspaceId: 'ws-1', itemId: 'item-3', mailbox: MAILBOX, label: 'New email', tab: null }, said);

      expect(said).toHaveBeenCalledWith({ what: '“New email”: the mailbox would not make the draft' });
      expect(vi.mocked(makeTheDraft).mock.calls[0]![2]).toBeNull();
    });
  });
});
