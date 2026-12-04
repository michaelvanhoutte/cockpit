import { QueryObserver, type QueryClient } from '@tanstack/react-query';
import { REWRITE_OPEN_FOR_MS, rewriteIsUnderWay, type RewriteHistoryEntry, type RewriteHistoryResponse } from '@cockpit/shared';
import { rewriteHistoryForItemQuery } from './queries';

/** How many `whenARewriteEnds` are watching each Item history, by its query's hash: only these are read again after a failed read. */
const watched = new Map<string, number>();

/**
 * Each open Item history that shows a rewrite under way is read again for an announcement ("Item form: a description can't be
 * rewritten once words were added at its end…", issue 2160): the job's end is announced, including one that wrote nothing, and
 * changes nothing the snapshot draws. **One being read is read again**, since a read begun before the end holds the row still
 * pending, and so is one watched for a rewrite's end (`whenARewriteEnds`) whose read failed and holds nothing.
 *
 * **Every open one that was read is read again for a change this tab did not make** (`fromElsewhere`): a rewrite asked in
 * another tab changes nothing the snapshot draws either, and the design has the form read *Rewriting…* in any tab.
 */
export function readRewritesUnderWay(client: QueryClient, fromElsewhere = false): void {
  const now = Date.now();
  for (const query of client.getQueryCache().findAll({ queryKey: ['rewriteHistory', 'item'] })) {
    const held = query.state.data as RewriteHistoryResponse | undefined;
    const failedEmpty = held === undefined && query.state.status === 'error' && (watched.get(query.queryHash) ?? 0) > 0;
    const underWay = held?.entries.some((entry) => rewriteIsUnderWay(entry, now)) ?? false;
    if (query.isActive() && (query.state.fetchStatus === 'fetching' || failedEmpty || underWay || (fromElsewhere && held !== undefined))) {
      void client.invalidateQueries({ queryKey: query.queryKey });
    }
  }
}

/**
 * The row `attemptId` names once it has settled, or undefined where it is not settled within the time a rewrite is read as under
 * way: how the tab that merged with the tickbox on learns how the rewrite it asked for ended, with no form open ("Merge into an
 * Item: a ticked rewrite is skipped without a word…", issue 2161). **Watched, never asked again and again**: watching the Item's
 * history keeps it open, so the announcement of the rewrite's end reads it again (`readRewritesUnderWay`), as for an open form.
 */
export function whenARewriteEnds(client: QueryClient, itemId: string, attemptId: string): Promise<RewriteHistoryEntry | undefined> {
  return new Promise((resolve) => {
    const observer = new QueryObserver(client, rewriteHistoryForItemQuery(itemId));
    const hash = observer.getCurrentQuery().queryHash;
    watched.set(hash, (watched.get(hash) ?? 0) + 1);
    let done = false;
    const ended = (row: RewriteHistoryEntry | undefined) => {
      if (done) return;
      done = true;
      clearTimeout(timer);
      const left = (watched.get(hash) ?? 1) - 1;
      if (left > 0) watched.set(hash, left);
      else watched.delete(hash);
      // Later than the subscription itself, which may answer before it has returned its own end.
      queueMicrotask(stop);
      resolve(row);
    };
    const timer = setTimeout(() => ended(undefined), REWRITE_OPEN_FOR_MS);
    const stop = observer.subscribe((result) => {
      const row = result.data?.entries.find((entry) => entry.id === attemptId);
      if (row && row.status !== 'pending') ended(row);
    });
  });
}
