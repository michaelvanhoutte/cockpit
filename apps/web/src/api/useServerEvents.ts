import { useEffect } from 'react';
import { useQueryClient, type QueryClient } from '@tanstack/react-query';
import { serverEventSchema, streamOpenedSchema } from '@cockpit/shared';
import { cameOnline, foundOffline } from '../opening';
import { isOffline, useStanding } from '../offline';
import { RECONNECTED } from '../updating';
import { announceCheckEnded } from '../checkEnds';
import { diagnoseConnection } from './loadFailure';
import { readForAnnouncement, readWhereBehind } from './snapshotReads';

/**
 * Liveness via SSE (architecture, "The read model: persisted snapshot,
 * revalidate, push", §5.2): the server pushes "something changed" events and the
 * client revalidates the affected snapshot.
 *
 * `EventSource` reconnects on its own, but only from *some* failures, and the
 * split is the opposite of what you would want. Measured 2026-08-31 against the
 * built app, counting attempts over twenty seconds:
 *
 * | how the stream failed              | attempts | outcome            |
 * |------------------------------------|----------|--------------------|
 * | connection dropped (a wifi blip)   | 7        | retries ~every 3s  |
 * | answered with a redirect to sign in| 1        | dead for good      |
 * | answered `503`                     | 1        | dead for good      |
 *
 * So the browser handles the failure that heals itself anyway, and gives up
 * permanently on the two that need handling. A dead stream is invisible: no
 * error surfaces, the screen simply stops being true, and with the tab left
 * open and looked at there is no focus event to catch up on either.
 *
 * Hence this: notice a permanently closed stream and open a new one, backing
 * off so a deployment that is down is not hammered by every open tab.
 */

/** Matches what EventSource itself uses for its own retries. */
const FIRST_WAIT_MS = 3_000;
const LONGEST_WAIT_MS = 60_000;

/** Loaded when an announcement or a reconnect comes, so the initial bundle holds none of it (issue 2160). */
const readRewritesUnderWay = (client: QueryClient) => void import('./rewriteReads').then((module) => module.readRewritesUnderWay(client));

export function useServerEvents() {
  const queryClient = useQueryClient();
  // No stream while working offline: it is closed, and opened again on Go online.
  const { chosen } = useStanding();

  useEffect(() => {
    if (chosen) return;
    let source: EventSource | null = null;
    let retry: ReturnType<typeof setTimeout> | undefined;
    let wait = FIRST_WAIT_MS;
    let unmounted = false;
    let streamsMade = 0;

    // One reachability check at a time: a stream the browser keeps retrying
    // reports an error each time, and each is not a reason for another request.
    let checking = false;
    const checkTheServer = async () => {
      if (checking || isOffline()) return;
      checking = true;
      try {
        if ((await diagnoseConnection()) === 'offline' && !unmounted) await foundOffline(queryClient);
      } finally {
        checking = false;
      }
    };

    const listen = () => {
      const stream = new EventSource('/v1/events');
      source = stream;
      // Whichever way it comes up again - the browser retrying this stream, or
      // a replacement made after it gave up - is a reconnect.
      const replacement = streamsMade++ > 0;
      let wasUp = false;

      stream.addEventListener('open', () => {
        // Back to square one, so a later failure waits the short time again.
        wait = FIRST_WAIT_MS;
        // The server answering ends offline that was found (`offline.ts`); one
        // the person chose stays until they say so.
        cameOnline(queryClient);
        // Up again after a drop: a deploy drops every open stream, so this is
        // how a tab learns a new version may be out (updating.ts, RECONNECTED).
        if (wasUp || replacement) {
          globalThis.dispatchEvent(new Event(RECONNECTED));
          // Announcements were missed while it was down, so every copy held is
          // marked out of date: a filing reads a copy so marked before it is
          // built (`useLatestSnapshot`). What is on screen is read again by
          // `opened` below where it is behind; against an older Worker, which
          // sends no `opened`, it follows with the next read.
          void queryClient.invalidateQueries({ queryKey: ['snapshot'], refetchType: 'none' });
          void queryClient.invalidateQueries({ queryKey: ['finishedItems'], refetchType: 'none' });
          void queryClient.invalidateQueries({ queryKey: ['closedItems'], refetchType: 'none' });
          readRewritesUnderWay(queryClient);
        }
        wasUp = true;
      });

      // The stream's first message names the newest change the account had taken
      // when it opened. A change stored after this tab read a copy and before the
      // stream's cursor was set is announced nowhere else, so each Workspace
      // whose copy is behind it is read (`snapshotReads.ts`).
      stream.addEventListener('opened', (message) => {
        let parsed;
        try {
          parsed = streamOpenedSchema.safeParse(JSON.parse(message.data));
        } catch {
          return;
        }
        if (!parsed.success || !parsed.data.upTo) return;
        readWhereBehind(queryClient, parsed.data.upTo);
      });

      stream.addEventListener('change', (message) => {
        const parsed = serverEventSchema.safeParse(JSON.parse(message.data));
        if (!parsed.success) return;
        // A sentence's change moves the list of sentences and nothing a Workspace draws,
        // and is skipped where the held list already holds it, as a snapshot's is (issue 1370).
        if (parsed.data.type === 'remembered_sentences_changed') {
          const { at } = parsed.data;
          const upTo = queryClient.getQueryData<{ upTo?: string }>(['rememberedSentences'])?.upTo;
          if (!at || !upTo || upTo < at) void queryClient.invalidateQueries({ queryKey: ['rememberedSentences'] }, { cancelRefetch: false });
          return;
        }
        // A check's end moves the history of one connection and nothing in the
        // snapshot: only that connection's open view reads again (issue 1143).
        if (parsed.data.type === 'connection_history_changed') {
          // And the Inbox's ↻, where it waits on this connection ("Inbox: mail you just labelled waits for the five-minute check, or a Check now per connection in Settings: add a ↻ to the Inbox heading that checks them all now", issue 1835).
          announceCheckEnded(parsed.data);
          void queryClient.invalidateQueries({
            queryKey: ['connectionHistory', parsed.data.workspaceId, parsed.data.sourceAccountId],
          });
          return;
        }
        // What a tab does with an announcement is `snapshotReads.ts`: skipped when
        // this tab already holds the change - a change it made itself, read after
        // its answer - and otherwise read without cancelling a read in progress.
        //
        // **The snapshot only.** The list below is 500 bytes and is not what
        // `upTo` says anything about, so skipping it on a current snapshot
        // would leave a workspace renamed elsewhere wearing its old name in the
        // bar - reachable without anyone making a change here at all, since a
        // snapshot refetched on window focus is enough to satisfy the guard.
        readForAnnouncement(queryClient, parsed.data);
        readRewritesUnderWay(queryClient);
        // The list too, because creating a workspace is announced on the new
        // workspace and nothing else would ever refetch it - so another tab
        // would keep showing the tabs it had when it loaded. The event says
        // nothing *about* the change, only that there was one and when
        // (architecture, "The read model"), so the list is revalidated rather
        // than reasoned about.
        void queryClient.invalidateQueries({ queryKey: ['workspaces'] });
      });

      stream.addEventListener('error', () => {
        // A stream still trying is left alone: that is EventSource doing the
        // job itself, and interfering would open a second stream alongside it.
        if (unmounted) return;
        // Still trying, and /health unreachable: the server is not answering (offline.ts).
        if (stream.readyState !== EventSource.CLOSED) return void checkTheServer();
        stream.close();
        void afterDeath();
      });
    };

    const afterDeath = async () => {
      // Anything but a dead connection is re-read, because `EventSource`
      // reports that it stopped and never why: there is no status here to tell
      // a sign-in that went from a request that vanished, and both want the
      // same move. Being offline is the one case that does not, since there is
      // nothing to re-read it against.
      //
      // Re-reading is how it gets said out loud: the read fails the same way,
      // with a status this time, and the screen the person already knows
      // explains it. Deliberately not a second way of announcing it, and
      // deliberately not a navigation — a tab showing your work keeps showing
      // it (functional definition, "Offline / local-first behavior").
      //
      // Both keys, because they answer different halves. The snapshot is what a
      // workspace renders an error for, so it is what puts the reason on
      // screen; who is signed in is what the shell watches, so it is what sends
      // the browser to the logon page when the answer is that nobody is. The
      // workspace *list* is neither: Layout takes only its `data`, so
      // invalidating that would fail again in silence.
      const reason = await diagnoseConnection();
      if (reason === 'offline' && !unmounted) void foundOffline(queryClient);
      if (reason !== 'offline') {
        void queryClient.invalidateQueries({ queryKey: ['snapshot'] });
        void queryClient.invalidateQueries({ queryKey: ['me'] });
      }
      if (unmounted) return;
      retry = setTimeout(listen, wait);
      wait = Math.min(wait * 2, LONGEST_WAIT_MS);
    };

    listen();

    return () => {
      unmounted = true;
      clearTimeout(retry);
      source?.close();
    };
  }, [queryClient, chosen]);
}
