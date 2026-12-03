import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import { rewriteIsUnderWay, type Item } from '@cockpit/shared';
import { rewriteHistoryForItemQuery } from './api/queries';
import { changesOn, latestTextChange, noteFor, rememberSeenChange, seenChangeIn } from './cockpitChanges';
import { browserStore } from './lastVisited';
import { useIsOffline } from './offline';
import { savedReadUnusable } from './persistence';

/** How often a rewrite under way is looked at again. */
const REWRITE_READ_EVERY_MS = 3_000;

/**
 * What Cockpit changed on one item, for its form: the times it did, the note
 * under the tabs and what has been seen ("Show what Cockpit changed on the item
 * itself, and name it for what it is", issue 690).
 *
 * **Read when the form opens, behind the paint, and again whenever the item
 * changes.** The live update refreshes the snapshot and not the history, and a
 * rewrite that lands while the form is open changes the item, so that is the
 * trigger rather than a push of its own. A failed read is the tab's to show,
 * with a retry; the note is simply absent.
 */
export function useCockpitChanges(itemId: string, item: Item | undefined) {
  const history = useQuery({
    ...rewriteHistoryForItemQuery(itemId),
    // A rewrite under way settles with no change to the Item where it leaves the words as they were ("Item form: a description
    // can't be rewritten once words were added at its end…", issue 2160), so it is read again every few seconds until it has.
    refetchInterval: (query) => (query.state.data?.entries.some((entry) => rewriteIsUnderWay(entry, Date.now())) ? REWRITE_READ_EVERY_MS : false),
  });
  const { refetch } = history;
  const offline = useIsOffline();
  // Offline with nothing held: the read is paused, not failed, so it is said
  // here rather than left "looking" for good.
  const unavailableOffline = offline && history.data === undefined;

  const changed = item
    ? `${item.updatedAt}|${item.title}|${item.description ?? ''}|${item.filingSuggestions?.find((one) => one.kind === 'panel')?.panelId ?? ''}`
    : null;
  const read = useRef<string | null>(null);
  useEffect(() => {
    if (changed === null) return;
    // The first look at the item is the read that opened the form.
    if (read.current !== null && read.current !== changed) void refetch();
    read.current = changed;
  }, [changed, refetch]);

  const entries = history.data?.entries;
  const changes = useMemo(() => changesOn(entries ?? []), [entries]);

  /** Bumped when something is seen, so the form is drawn again and reads the store afresh. */
  const [, setSeenAt] = useState(0);
  // Read at each render: a short list, and the store is the one place it is true.
  const seen = seenChangeIn(browserStore(), itemId);
  const note = useMemo(() => noteFor(entries ?? [], seen), [entries, seen]);

  const latest = useMemo(() => latestTextChange(entries ?? []), [entries]);
  /** Records the newest change to a text as seen, for whatever the person did that answers it: opened the tab, or saved a text. */
  const markSeen = useCallback(() => {
    if (!latest) return;
    rememberSeenChange(browserStore(), itemId, latest.id);
    setSeenAt((was) => was + 1);
  }, [itemId, latest]);

  return {
    /** Every row, settled or not: what a rewrite under way is read from. */
    entries,
    changes,
    note,
    markSeen,
    error: history.error,
    /** Saved here by an older version, and not read since: it can't be loaded offline. */
    savedByAnOlderVersion:
      unavailableOffline && savedReadUnusable(rewriteHistoryForItemQuery(itemId).queryKey),
    /** Offline, and never opened here: it can't be loaded offline. */
    unavailableOffline:
      unavailableOffline && !savedReadUnusable(rewriteHistoryForItemQuery(itemId).queryKey),
    loading: !offline && history.data === undefined && history.error === null,
    retry: () => void refetch(),
  };
}
