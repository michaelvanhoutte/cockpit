import type { QueryClient } from '@tanstack/react-query';
import { rewriteIsUnderWay, type RewriteHistoryResponse } from '@cockpit/shared';

/**
 * Each open Item history that shows a rewrite under way is read again for an announcement ("Item form: a description can't be
 * rewritten once words were added at its end…", issue 2160): the job's end is announced, including one that wrote nothing, and
 * changes nothing the snapshot draws. **One being read is read again**, since a read begun before the end holds the row still
 * pending.
 */
export function readRewritesUnderWay(client: QueryClient): void {
  const now = Date.now();
  for (const query of client.getQueryCache().findAll({ queryKey: ['rewriteHistory', 'item'] })) {
    const held = query.state.data as RewriteHistoryResponse | undefined;
    if (query.isActive() && (query.state.fetchStatus === 'fetching' || held?.entries.some((entry) => rewriteIsUnderWay(entry, now)))) {
      void client.invalidateQueries({ queryKey: query.queryKey });
    }
  }
}
