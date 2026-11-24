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
