import { useCallback, useMemo, useState } from 'react';
import { queryOptions, useQueries, useQueryClient } from '@tanstack/react-query';
import type { ClosedItems, FinishedItems } from '@cockpit/shared';
import { fetchClosedItems } from './client';

/**
 * What one ending's row of a board has read of the Panel's closings ("Endings: the board's Done column forgets closings
 * after a day", issue 1958): pages of `CLOSED_PAGE_SIZE`, newest first, each asked for from the oldest Item of the last.
 *
 * **Read when a row is opened and kept for this tab**, as *All items*' finished Items are
 * (`finishedItemsQuery`), and **never saved for offline use** (`savedReads.ts` names no check for it), so a row opened
 * without a connection says it could not be read. **Read again beside the Workspace's read** (`snapshotReads.ts`), for
 * this tab's own changes and for announced ones, as many pages as were held: the pages are the only source of an Item
 * older than a day, so an old one moved, reopened or dismissed would otherwise be drawn as it was.
 */
export const closedRowQuery = (workspaceId: string, panelId: string, ending: string) =>
  queryOptions({
    queryKey: ['closedItems', workspaceId, panelId, ending],
    queryFn: async ({ client }): Promise<{ pages: ClosedItems[] }> => {
      // As many pages as were held, so a read for a change does not shorten what the row shows.
      const held = client.getQueryData<{ pages: ClosedItems[] }>(['closedItems', workspaceId, panelId, ending])?.pages.length ?? 1;
      const pages = [await fetchClosedItems(workspaceId, panelId, ending, null)];
      while (pages.length < held) {
        const last = pages.at(-1)!;
        const after = last.items.at(-1);
        if (!last.more || !after?.completedAt) break;
        pages.push(await fetchClosedItems(workspaceId, panelId, ending, { completedAt: after.completedAt, id: after.id }));
      }
      return { pages };
    },
    staleTime: Infinity,
    gcTime: Infinity,
  });

/** The key of the row for an ending, `none` for *Done*, which is also what the read is asked with. */
export const closedRowEnding = (endingId: string | null) => endingId ?? 'none';

/** One opened row's pages. */
export interface ClosedRowPages {
  /** The first page is on its way. */
  reading: boolean;
  /** The first page could not be read. */
  failed: boolean;
  /** An older page is on its way. */
  readingMore: boolean;
  /** An older page could not be read. */
  moreFailed: boolean;
  /** Whether an older page follows what has been read. */
  more: boolean;
  /** Every page read, as the one read `withFinishedItems` merges. */
  read: FinishedItems | null;
}

/**
 * The pages of the rows opened (`open`, as the endings they are: null for *Done*), the read of the next one and the
 * try again of a page that failed.
 */
export function useClosedRows(workspaceId: string, panelId: string, open: readonly (string | null)[]) {
  const client = useQueryClient();
  const [more, setMore] = useState<Record<string, 'reading' | 'failed'>>({});
  const queries = useQueries({
    queries: open.map((endingId) => ({ ...closedRowQuery(workspaceId, panelId, closedRowEnding(endingId)), retry: false })),
  });

  const rows = useMemo(() => {
    const byEnding = new Map<string, ClosedRowPages>();
    open.forEach((endingId, at) => {
      const query = queries[at]!;
      const pages = query.data?.pages ?? [];
      const ending = closedRowEnding(endingId);
      byEnding.set(ending, {
        // Waiting on a connection that is not there is a read that could not be made, which a row says as a failed one.
        reading: query.data === undefined && !query.isError && query.fetchStatus !== 'paused',
        failed: query.data === undefined && (query.isError || query.fetchStatus === 'paused'),
        readingMore: more[ending] === 'reading',
        moreFailed: more[ending] === 'failed',
        more: pages.at(-1)?.more ?? false,
        read: pages.length === 0 ? null : joined(pages),
      });
    });
    return byEnding;
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open.join('|'), queries.map((query) => `${query.dataUpdatedAt}${query.status}${query.fetchStatus}`).join('|'), more]);

  const readMore = useCallback(
    async (endingId: string | null) => {
      const ending = closedRowEnding(endingId);
      const key = closedRowQuery(workspaceId, panelId, ending).queryKey;
      const held = client.getQueryData<{ pages: ClosedItems[] }>(key);
      const last = held?.pages.at(-1)?.items.at(-1);
      if (!held || !last?.completedAt) return;
      setMore((now) => ({ ...now, [ending]: 'reading' }));
      try {
        const next = await fetchClosedItems(workspaceId, panelId, ending, { completedAt: last.completedAt, id: last.id });
        // The pages were read again while this one was on its way: its place in them is unknown, so it is dropped and asked for once more.
        if (client.getQueryData(key) === held) client.setQueryData<{ pages: ClosedItems[] }>(key, { pages: [...held.pages, next] });
        setMore(({ [ending]: _read, ...rest }) => rest);
      } catch {
        setMore((now) => ({ ...now, [ending]: 'failed' }));
      }
    },
    [client, workspaceId, panelId],
  );

  /** Reads the first page again, for a row that could not be read. */
  const tryAgain = useCallback(
    (endingId: string | null) => {
      void client.refetchQueries({ queryKey: closedRowQuery(workspaceId, panelId, closedRowEnding(endingId)).queryKey, exact: true });
    },
    [client, workspaceId, panelId],
  );

  return { rows, readMore, tryAgain };
}

/** The pages as one read, in the order they were made. */
function joined(pages: readonly ClosedItems[]): FinishedItems {
  return {
    items: pages.flatMap((page) => page.items),
    filings: pages.flatMap((page) => page.filings),
    attachments: pages.flatMap((page) => page.attachments),
    additions: pages.flatMap((page) => page.additions ?? []),
    children: pages.flatMap((page) => page.children ?? []),
    stories: pages.flatMap((page) => page.stories ?? []),
  };
}
