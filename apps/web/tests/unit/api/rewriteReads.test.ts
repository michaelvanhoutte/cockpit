import { describe, expect, it, vi } from 'vitest';
import { QueryClient, QueryObserver } from '@tanstack/react-query';
import type { RewriteHistoryEntry, RewriteHistoryResponse } from '@cockpit/shared';

const fetchRewriteHistoryForItem = vi.hoisted(() => vi.fn());
vi.mock('../../../src/api/client', async (importOriginal) => ({ ...(await importOriginal<object>()), fetchRewriteHistoryForItem }));

import { readRewritesUnderWay, whenARewriteEnds } from '../../../src/api/rewriteReads';

const row = (status: string): RewriteHistoryEntry =>
  ({ id: 'attempt', itemId: 'item', status, looksAt: 'rewrite', message: null, descriptionBefore: 'Before', descriptionAfter: null, attemptedAt: '2026-11-19T10:00:00.000Z' }) as RewriteHistoryEntry;
const history = (...entries: RewriteHistoryEntry[]): RewriteHistoryResponse => ({ entries }) as RewriteHistoryResponse;

describe('Triage', () => {
  it("learns how a ticked merge's rewrite ended from the announcement of its end, after the first read of the Item's history failed", async () => {
    const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    fetchRewriteHistoryForItem.mockRejectedValueOnce(new Error('offline for a moment'));
    const ended = whenARewriteEnds(client, 'item', 'attempt');
    await vi.waitFor(() => expect(fetchRewriteHistoryForItem).toHaveBeenCalledTimes(1));
    await vi.waitFor(() => expect(client.getQueryState(['rewriteHistory', 'item', 'item'])?.status).toBe('error'));
    fetchRewriteHistoryForItem.mockResolvedValueOnce(history(row('left-as-is')));

    // The stream announces the rewrite's end.
    readRewritesUnderWay(client);

    await expect(ended).resolves.toMatchObject({ id: 'attempt', status: 'left-as-is' });
  });

  it("leaves a form's failed read of an Item's history alone on an announcement, where nothing watches it for a rewrite's end", async () => {
    const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    fetchRewriteHistoryForItem.mockReset();
    fetchRewriteHistoryForItem.mockRejectedValue(new Error('that Item is gone'));
    const { rewriteHistoryForItemQuery } = await import('../../../src/api/queries');
    const form = new QueryObserver(client, rewriteHistoryForItemQuery('gone')).subscribe(() => {});
    await vi.waitFor(() => expect(client.getQueryState(['rewriteHistory', 'item', 'gone'])?.status).toBe('error'));

    readRewritesUnderWay(client);
    await new Promise((resolve) => setTimeout(resolve, 20));

    expect(fetchRewriteHistoryForItem).toHaveBeenCalledTimes(1);
    form();
  });

  describe("an open form's history, with no rewrite under way in it", () => {
    async function anOpenForm() {
      const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
      fetchRewriteHistoryForItem.mockReset();
      fetchRewriteHistoryForItem.mockResolvedValueOnce(history(row('rewritten')));
      const { rewriteHistoryForItemQuery } = await import('../../../src/api/queries');
      const form = new QueryObserver(client, rewriteHistoryForItemQuery('item')).subscribe(() => {});
      await vi.waitFor(() => expect(client.getQueryState(['rewriteHistory', 'item', 'item'])?.status).toBe('success'));
      fetchRewriteHistoryForItem.mockResolvedValueOnce(history(row('rewritten')));
      return { client, form };
    }

    it('is read again on a change another tab made, so a rewrite asked there reads Rewriting… here', async () => {
      const { client, form } = await anOpenForm();

      readRewritesUnderWay(client, true);

      await vi.waitFor(() => expect(fetchRewriteHistoryForItem).toHaveBeenCalledTimes(2));
      form();
    });

    it('is not read again on a change this tab made', async () => {
      const { client, form } = await anOpenForm();

      readRewritesUnderWay(client, false);
      await new Promise((resolve) => setTimeout(resolve, 20));

      expect(fetchRewriteHistoryForItem).toHaveBeenCalledTimes(1);
      form();
    });
  });
});
