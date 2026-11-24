import { describe, expect, it, vi } from 'vitest';
import { QueryClient, QueryObserver } from '@tanstack/react-query';
import type { ClosedItems, Item } from '@cockpit/shared';

const fetchClosedItems = vi.hoisted(() => vi.fn());
vi.mock('../../../src/api/client', () => ({ fetchClosedItems }));

import { closedRowQuery } from '../../../src/api/closedItems';
import { readAfterOwnChange } from '../../../src/api/snapshotReads';

const item = (id: string, completedAt: string) => ({ id, completedAt }) as Item;
const page = (items: Item[], more: boolean): ClosedItems => ({ items, filings: [], attachments: [], more });

describe('Panels', () => {
  it("reads a Closed row's pages again after this tab's own change, as many as were held, so an old Item moved from a page is not drawn where it was", async () => {
    const first = page([item('b', '2026-10-02T00:00:00.000Z')], true);
    const second = page([item('a', '2026-10-01T00:00:00.000Z')], false);
    const client = new QueryClient();
    const query = closedRowQuery('ws', 'panel', 'rejected');
    fetchClosedItems.mockResolvedValueOnce(first);
    const watching = new QueryObserver(client, query).subscribe(() => {});
    await vi.waitFor(() => expect(client.getQueryData(query.queryKey)).toBeDefined());
    client.setQueryData(query.queryKey, { pages: [first, second] });
    fetchClosedItems.mockClear();
    fetchClosedItems.mockResolvedValueOnce(page([item('b', '2026-10-02T00:00:00.000Z')], true)).mockResolvedValueOnce(page([], false));

    readAfterOwnChange(client, 'ws');

    await vi.waitFor(() => expect(fetchClosedItems).toHaveBeenCalledTimes(2));
    expect(fetchClosedItems).toHaveBeenNthCalledWith(1, 'ws', 'panel', 'rejected', null);
    expect(fetchClosedItems).toHaveBeenNthCalledWith(2, 'ws', 'panel', 'rejected', { completedAt: '2026-10-02T00:00:00.000Z', id: 'b' });
    await vi.waitFor(() => expect((client.getQueryData(query.queryKey) as { pages: ClosedItems[] }).pages[1]!.items).toEqual([]));
    watching();
  });
});

describe('Panels', () => {
  it("reads a Closed row's pages again for an announced change and for a stream that opened after a newer one", async () => {
    const { readForAnnouncement, readWhereBehind } = await import('../../../src/api/snapshotReads');
    const client = new QueryClient();
    const query = closedRowQuery('ws', 'panel', 'rejected');
    fetchClosedItems.mockResolvedValue({ ...page([item('b', '2026-10-02T00:00:00.000Z')], false), upTo: '2026-11-01T00:00:00.000Z' });
    const watching = new QueryObserver(client, query).subscribe(() => {});
    await vi.waitFor(() => expect(client.getQueryData(query.queryKey)).toBeDefined());

    fetchClosedItems.mockClear();
    readForAnnouncement(client, { type: 'snapshot_invalidated', workspaceId: 'ws', at: '2026-11-02T00:00:00.000Z' });
    await vi.waitFor(() => expect(fetchClosedItems).toHaveBeenCalledTimes(1));

    fetchClosedItems.mockClear();
    readWhereBehind(client, '2026-11-05T00:00:00.000Z');
    await vi.waitFor(() => expect(fetchClosedItems).toHaveBeenCalled());
    watching();
  });

  it('drops a page read after the row was read again, which no longer says where that page belongs', async () => {
    const { useClosedRows } = await import('../../../src/api/closedItems');
    const { renderHook, act, waitFor } = await import('@testing-library/react');
    const { createElement } = await import('react');
    const { QueryClientProvider } = await import('@tanstack/react-query');
    const client = new QueryClient();
    const key = closedRowQuery('ws', 'panel', 'rejected').queryKey;
    fetchClosedItems.mockResolvedValueOnce(page([item('b', '2026-10-02T00:00:00.000Z')], true));
    const { result } = renderHook(() => useClosedRows('ws', 'panel', ['rejected']), {
      wrapper: ({ children }) => createElement(QueryClientProvider, { client }, children),
    });
    await waitFor(() => expect(result.current.rows.get('rejected')?.more).toBe(true));
    let land!: (read: ClosedItems) => void;
    fetchClosedItems.mockReturnValueOnce(new Promise<ClosedItems>((resolve) => (land = resolve)));

    let reading!: Promise<void>;
    act(() => {
      reading = result.current.readMore('rejected');
    });
    client.setQueryData(key, { pages: [page([item('c', '2026-10-03T00:00:00.000Z')], true)] });
    await act(async () => {
      land(page([item('a', '2026-10-01T00:00:00.000Z')], false));
      await reading;
    });

    expect((client.getQueryData(key) as { pages: ClosedItems[] }).pages).toHaveLength(1);
  });
});
