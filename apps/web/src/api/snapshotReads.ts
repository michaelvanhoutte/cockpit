import type { QueryClient } from '@tanstack/react-query';
import { ACCOUNT_WIDE, rewriteIsUnderWay, type RewriteHistoryResponse } from '@cockpit/shared';
import type { ServerEvent } from '@cockpit/shared';
import { changes } from './changes';

/**
 * When the tab reads a Workspace again ("Read a Workspace once after your
 * changes, and never restart a read in progress", issue 1332).
 *
 * Rules about not reading what the tab need not and not throwing away a read
 * already on its way:
 *
 * 1. **After its own changes, once, when its queue empties** - not once per
 *    change. A burst of five reads once, after the fifth is answered.
 * 2. **An announcement of a change the tab stored itself is skipped.** The
 *    answer carries the stamp the announcement will (`commandResultSchema`'s
 *    `at`), so "is this mine" is a comparison, never a guess: while a read is
 *    owed for a change stored at or after the announced time, that read will
 *    hold it, and one on its way that began after the answer says so when it
 *    lands (`upTo`).
 * 3. **Nothing cancels a read in progress.** What arrives meanwhile - an
 *    announcement, or a change answered - is read once more after it lands,
 *    unless the read that landed already holds it.
 * 4. **A Workspace this tab has deleted is not read** ("Show a Workspace
 *    rename, colour, delete or reorder the moment you make it", issue 1365),
 *    answered or not.
 *
 * 5. **A Workspace's finished Items are read beside it** ("Fetch a Workspace's
 *    finished Items the first time All items opens", issue 1434), on the same
 *    terms: at once where *All items* is on screen, and otherwise only marked out
 *    of date, to be read on its next opening. A Workspace whose finished Items
 *    were never fetched has nothing to read.
 * 6. **The pages of a board's Closed rows are read beside it** ("Endings: the
 *    board's Done column forgets closings after a day", issue 1958), on the same
 *    terms: each row asked for is read again, as many pages as it held, and stamped
 *    by its first page.
 *
 * Every uncertainty reads, as the app did before: an announcement or answer
 * without a stamp (an older Worker) is never skipped.
 */

/** Stands for the time of a change that gave none: later than any stamp, so a read is always owed. */
const UNTIMED = '~';

/**
 * Reads owed for this tab's own changes, by Workspace ('' for every one), each with
 * the newest stamp the server gave them ('' where it gave none).
 */
const owed = new Map<string, string>();
let owedTo: QueryClient;

// The last change answered, or refused, is the moment the queue is empty.
changes.subscribe(readWhatIsOwed);

/**
 * This tab changed something and the server has answered: the snapshots under
 * `workspaceId` ('' for every Workspace) are owed a read, made once the queue has
 * emptied. `stamp` is the time the answer gave the change (`commandResultSchema`'s
 * `at`), if it gave one.
 */
export function readAfterOwnChange(client: QueryClient, workspaceId: string, stamp = ''): void {
  // The queue sends in order, so the latest answer is the newest stamp - or none, which covers nothing.
  owed.set(workspaceId, stamp);
  owedTo = client;
  readWhatIsOwed();
}

function readWhatIsOwed(): void {
  if (changes.unanswered() > 0) return;
  for (const [workspaceId, stamp] of owed) read(owedTo, workspaceId, stamp || UNTIMED, false);
  owed.clear();
}

/** The reads a Workspace has, each kept under its Workspace's id: its snapshot and, once fetched, its finished Items and the pages of a board's Closed rows. */
const READS_OF_A_WORKSPACE = ['snapshot', 'finishedItems', 'closedItems'] as const;

/** The newest change a read is built on: a Closed row's is that of its first page, which was read last. */
function stampOf(data: unknown): string {
  const read = data as { upTo?: string; pages?: { upTo?: string }[] } | undefined;
  return read?.upTo ?? read?.pages?.[0]?.upTo ?? '';
}

/**
 * Reads the snapshots under `key`, and the finished Items beside them, never in
 * place of a read in flight: that is left to land, and followed by one more
 * unless what it holds is at least `upTo`. However many wait on one read, they find the one more already started
 * and join it.
 *
 * **`marked`** says the copy is out of date - another device changed something.
 * A read for this tab's own changes does not mark it: they are drawn over the
 * held copy until it lands, so a filing made meanwhile can be built on it
 * without waiting. A copy nothing is showing is marked either way, so the next
 * to ask reads it.
 */
function read(client: QueryClient, workspaceId: string, upTo: string, marked: boolean): void {
  for (const kind of READS_OF_A_WORKSPACE) {
    const queryKey = workspaceId === '' ? [kind] : [kind, workspaceId];
    for (const query of client.getQueryCache().findAll({ queryKey })) {
      // A Workspace deleted here is gone whether or not the server has said so yet: a read would find nothing.
      if (changes.deleting(String(query.queryKey[1]))) continue;
      const filters = { queryKey: query.queryKey, exact: true };
      const alongside = { cancelRefetch: false };
      const flying = query.state.fetchStatus === 'fetching';
      // Marked only when the copy is out of date or nothing shows it; a read for
      // this tab's own changes leaves a showing copy usable meanwhile, the one
      // more read included.
      const start = () => {
        if (marked || !query.isActive()) void client.invalidateQueries(filters, alongside);
        else void client.refetchQueries(filters, alongside);
      };
      start();
      if (flying) {
        const andOneMore = () => {
          if (upTo > stampOf(query.state.data)) start();
        };
        void query.promise?.then(andOneMore, andOneMore);
      }
    }
  }
}

/**
 * The server announced a change. Reads what it names, unless this tab already
 * holds it.
 *
 * **Held already** when the copy's `upTo` and the announced `at` - both the
 * account store's stamps, so they compare (`workspaceSnapshotSchema`) - say so;
 * or **about to be**, when a read is owed for a change of this tab's own stored
 * at or after it, which begins after that answer and so holds everything stored
 * up to it. **Every uncertainty reads**: a workspace with nothing cached, an
 * announcement without a time, a copy from before `upTo` existed, an answer
 * without a stamp - what the app does without this.
 */
export function readForAnnouncement(client: QueryClient, event: Exclude<ServerEvent, { type: 'remembered_sentences_changed' }>): void {
  const at = event.type === 'snapshot_invalidated' ? event.at : undefined;
  const workspaceId = event.workspaceId === ACCOUNT_WIDE ? '' : event.workspaceId;
  if (at) {
    // For every Workspace, held only where every copy holds it: the snapshots, and the finished Items of the Workspaces whose were fetched.
    const copies = (kind: (typeof READS_OF_A_WORKSPACE)[number]) =>
      client.getQueryCache().findAll({ queryKey: workspaceId ? [kind, workspaceId] : [kind] });
    const held = copies('snapshot');
    const upToAt = (query: { state: { data: unknown } }) => ((query.state.data as { upTo?: string } | undefined)?.upTo ?? '') >= at;
    // A finished copy nothing shows, marked out of date and not being read, is read on its next opening whatever this says, so it holds nothing back.
    const holds =
      held.length > 0 &&
      held.every(upToAt) &&
      copies('finishedItems').every((query) => upToAt(query) || (!query.isActive() && query.state.isInvalidated && query.state.fetchStatus !== 'fetching'));
    // Owed for this Workspace, or for every one; nothing owed, or an answer without a stamp, is '' and covers nothing.
    if (holds || (owed.get(event.workspaceId) ?? '') >= at || (owed.get('') ?? '') >= at) return;
  }
  read(client, workspaceId, at ?? UNTIMED, true);
}

/**
 * The live-updates stream opened when the account's newest change was `upTo`
 * ("Live updates: a change stored while a tab's event stream is opening never
 * reaches that tab", issue 1798). Each Workspace with a copy behind it, or still
 * on its way, is read as if that change were announced on it alone, so a copy
 * already current is not read again because another Workspace's is old.
 */
export function readWhereBehind(client: QueryClient, upTo: string): void {
  const behind = new Set<string>();
  for (const kind of READS_OF_A_WORKSPACE) {
    for (const query of client.getQueryCache().findAll({ queryKey: [kind] })) {
      if (stampOf(query.state.data) < upTo) behind.add(String(query.queryKey[1]));
    }
  }
  for (const workspaceId of behind) readForAnnouncement(client, { type: 'snapshot_invalidated', workspaceId, at: upTo });
}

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
