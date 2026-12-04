import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { render } from '@testing-library/react';
import { QueryClient, QueryClientProvider, QueryObserver } from '@tanstack/react-query';
import { useServerEvents } from '../../../src/api/useServerEvents';
import { diagnoseConnection } from '../../../src/api/loadFailure';
import { RECONNECTED } from '../../../src/updating';

/**
 * F1: reconnection is timing and branching, and both ends are replaced — jsdom
 * has no EventSource at all, and the diagnosis would otherwise reach for the
 * network. What this cannot prove is that a real browser's EventSource, once
 * replaced, actually delivers again; that is the single F3 walk in
 * tests/e2e/liveness.test.ts.
 */
vi.mock('../../../src/api/loadFailure', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../../../src/api/loadFailure')>()),
  diagnoseConnection: vi.fn(),
}));

const whyItStopped = vi.mocked(diagnoseConnection);

type Handler = (event: MessageEvent) => void;

/** Enough of EventSource to drive every way one can end. */
class FakeStream {
  static readonly CONNECTING = 0;
  static readonly OPEN = 1;
  static readonly CLOSED = 2;
  static made: FakeStream[] = [];

  readyState: number = FakeStream.CONNECTING;
  closed = false;
  #handlers = new Map<string, Handler[]>();

  constructor(readonly url: string) {
    FakeStream.made.push(this);
  }

  addEventListener(type: string, handler: Handler) {
    this.#handlers.set(type, [...(this.#handlers.get(type) ?? []), handler]);
  }

  close() {
    this.closed = true;
    this.readyState = FakeStream.CLOSED;
  }

  #fire(type: string, event: Partial<MessageEvent> = {}) {
    for (const handler of this.#handlers.get(type) ?? []) handler(event as MessageEvent);
  }

  /** The connection is established. */
  comesUp() {
    this.readyState = FakeStream.OPEN;
    this.#fire('open');
  }

  /** Refused outright: the browser gives up and will not try again. */
  refusedForGood() {
    this.readyState = FakeStream.CLOSED;
    this.#fire('error');
  }

  /** Dropped: the browser is already retrying by itself. */
  droppedAndRetrying() {
    this.readyState = FakeStream.CONNECTING;
    this.#fire('error');
  }

  /** The stream's first message: the newest change the account had taken when it opened. */
  opensAt(upTo: string | undefined) {
    this.#fire('opened', { data: JSON.stringify(upTo === undefined ? {} : { upTo }) } as Partial<MessageEvent>);
  }

  /** Something changed, pushed down the stream. */
  announces(change: unknown) {
    this.#fire('change', { data: JSON.stringify(change) } as Partial<MessageEvent>);
  }
}

function Listening() {
  useServerEvents();
  return null;
}

let client: QueryClient;

function open() {
  client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  // The workspace snapshot, because that is what WorkspacePage renders and what
  // therefore has somewhere to show a failure. The workspace *list* is read by
  // Layout, which takes no error and would swallow it.
  client.setQueryData(['snapshot', 'ws-work'], { items: [] });
  client.setQueryData(['workspaces'], { workspaces: [] });
  // And who is signed in, which is what the app shell watches to decide whether
  // to send the browser to the logon page.
  client.setQueryData(['me'], { user: { id: 'user-michael', name: 'Michael' } });
  render(
    <QueryClientProvider client={client}>
      <Listening />
    </QueryClientProvider>,
  );
}

/** Refuse the newest connection and let the diagnosis settle. */
async function refuseTheConnection() {
  FakeStream.made.at(-1)!.refusedForGood();
  await vi.advanceTimersByTimeAsync(0);
}

const madeSoFar = () => FakeStream.made.length;

beforeEach(() => {
  FakeStream.made = [];
  whyItStopped.mockReset();
  whyItStopped.mockResolvedValue('offline');
  vi.stubGlobal('EventSource', FakeStream);
  vi.useFakeTimers();
});

afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

describe('Updating', () => {
  describe('a stream coming back up is the signal that a new version may be out', () => {
    function listenForReconnects() {
      const heard = vi.fn();
      globalThis.addEventListener(RECONNECTED, heard);
      return { heard, stop: () => globalThis.removeEventListener(RECONNECTED, heard) };
    }

    it('says so when the browser retries a dropped stream and it comes up again', () => {
      const { heard, stop } = listenForReconnects();
      open();
      const stream = FakeStream.made.at(-1)!;

      stream.comesUp();
      expect(heard).not.toHaveBeenCalled();
      stream.droppedAndRetrying();
      stream.comesUp();

      expect(heard).toHaveBeenCalledTimes(1);
      stop();
    });

    it('says so when a replacement made after a refusal comes up', async () => {
      const { heard, stop } = listenForReconnects();
      open();
      await refuseTheConnection();
      await vi.advanceTimersByTimeAsync(3_000);

      FakeStream.made.at(-1)!.comesUp();

      expect(heard).toHaveBeenCalledTimes(1);
      stop();
    });
  });
});

describe('Offline', () => {
  describe('Cockpit keeps listening for changes after the connection is refused', () => {
    it('makes a new connection once the browser has given up on the old one', async () => {
      open();
      expect(madeSoFar()).toBe(1);

      await refuseTheConnection();
      await vi.advanceTimersByTimeAsync(2_999);
      expect(madeSoFar()).toBe(1);

      await vi.advanceTimersByTimeAsync(1);
      expect(madeSoFar()).toBe(2);
    });

    it('waits longer after each refusal, up to a ceiling', async () => {
      open();

      const waits = [3_000, 6_000, 12_000, 24_000, 48_000, 60_000, 60_000];
      for (const [attempt, wait] of waits.entries()) {
        await refuseTheConnection();
        await vi.advanceTimersByTimeAsync(wait - 1);
        expect(madeSoFar(), `still waiting ${wait}ms after refusal ${attempt + 1}`).toBe(attempt + 1);
        await vi.advanceTimersByTimeAsync(1);
        expect(madeSoFar(), `reconnected after ${wait}ms`).toBe(attempt + 2);
      }
    });

    it('goes back to the short wait once a connection has come up again', async () => {
      open();
      await refuseTheConnection();
      await vi.advanceTimersByTimeAsync(3_000); // second connection

      FakeStream.made.at(-1)!.comesUp();
      await refuseTheConnection();

      await vi.advanceTimersByTimeAsync(2_999);
      expect(madeSoFar()).toBe(2);
      await vi.advanceTimersByTimeAsync(1);
      expect(madeSoFar()).toBe(3);
    });

    it('leaves a connection the browser is still retrying by itself alone', async () => {
      open();

      FakeStream.made.at(-1)!.droppedAndRetrying();
      await vi.advanceTimersByTimeAsync(120_000);

      expect(madeSoFar()).toBe(1);
      expect(FakeStream.made[0]!.closed).toBe(false);
    });
  });

  describe('losing the connection says so instead of going quiet', () => {
    const situations = [
      { situation: 'Cockpit itself says this browser is not signed in', why: 'signed-out', reReads: true },
      {
        // A stopped stream reports no status, so nothing here can tell a
        // sign-in that went from a request that vanished. Re-reading is the
        // only way either of them ever gets said out loud, so anything that is
        // not plainly a dead connection has to cause one.
        situation: 'something answers and the stream still stopped',
        why: 'trouble',
        reReads: true,
      },
      { situation: 'nothing can be reached at all', why: 'offline', reReads: false },
    ] as const;

    it.each(situations)('$situation', async ({ why, reReads }) => {
      whyItStopped.mockResolvedValue(why);
      open();

      await refuseTheConnection();

      expect(client.getQueryState(['snapshot', 'ws-work'])?.isInvalidated ?? false).toBe(reReads);
      // Who is signed in as well, because that is what the shell watches: the
      // snapshot puts the reason on screen, this is what sends the browser to
      // the logon page when the answer is that nobody is.
      expect(client.getQueryState(['me'])?.isInvalidated ?? false).toBe(reReads);
    });
  });
});

describe('Workspace management', () => {
  describe('a workspace made or deleted in another tab reaches this one without a reload', () => {
    /**
     * One case, not two. Deleting takes the identical path - a change arrives,
     * the list is re-read - because the event says only "something changed"
     * and nothing here branches on what it was. A second case would be the
     * same data through the same query, and would go red and green with this
     * one for the same reasons.
     */
    it('re-reads the workspaces you have when a change arrives', async () => {
      open();
      const stream = FakeStream.made.at(-1)!;
      stream.comesUp();

      // A workspace announces itself on itself, and this tab has never heard
      // of it - so nothing but re-reading the list can bring it into the tabs.
      stream.announces({ type: 'snapshot_invalidated', workspaceId: 'ws-made-elsewhere' });
      await vi.advanceTimersByTimeAsync(0);

      expect(client.getQueryState(['workspaces'])?.isInvalidated ?? false).toBe(true);
    });
  });
});

describe('Live updates', () => {
  describe('a stream coming back up leaves every copy held marked out of date', () => {
    // Announcements were missed while it was down, and the next filing reads a
    // copy so marked before it is built (`useLatestSnapshot`). Marked, not
    // read: nothing is fetched until something asks.
    it('after the browser retries a dropped stream', () => {
      open();
      const stream = FakeStream.made.at(-1)!;
      stream.comesUp();
      client.setQueryData(['snapshot', 'ws-work'], { items: [] });
      expect(client.getQueryState(['snapshot', 'ws-work'])?.isInvalidated).toBe(false);

      stream.droppedAndRetrying();
      stream.comesUp();

      expect(client.getQueryState(['snapshot', 'ws-work'])?.isInvalidated).toBe(true);
    });
    it('does not mark a copy for the first time the stream comes up', () => {
      open();
      FakeStream.made.at(-1)!.comesUp();

      expect(client.getQueryState(['snapshot', 'ws-work'])?.isInvalidated).toBe(false);
    });
  });

  describe('a stream opening tells the tab whether it missed a change', () => {
    const heldAt = (upTo: string | undefined) => ({ items: [], upTo });

    it('reads the workspace again when the stream opens with a stamp newer than the copy held', async () => {
      open();
      client.setQueryData(['snapshot', 'ws-work'], heldAt('2026-09-08T10:00:03.000Z'));
      const stream = FakeStream.made.at(-1)!;
      stream.comesUp();

      stream.opensAt('2026-09-08T10:00:04.000Z');
      await vi.advanceTimersByTimeAsync(0);

      expect(client.getQueryState(['snapshot', 'ws-work'])?.isInvalidated).toBe(true);
    });

    it('reads nothing when the stream opens with a stamp the copy already holds', async () => {
      open();
      client.setQueryData(['snapshot', 'ws-work'], heldAt('2026-09-08T10:00:05.000Z'));
      const stream = FakeStream.made.at(-1)!;
      stream.comesUp();

      stream.opensAt('2026-09-08T10:00:04.000Z');
      await vi.advanceTimersByTimeAsync(0);

      expect(client.getQueryState(['snapshot', 'ws-work'])?.isInvalidated).toBe(false);
    });

    it('reads only the workspace whose copy is behind, not one already current beside it', async () => {
      open();
      client.setQueryData(['snapshot', 'ws-work'], heldAt('2026-09-08T10:00:04.000Z'));
      client.setQueryData(['snapshot', 'ws-home'], heldAt('2026-09-01T10:00:00.000Z'));
      const stream = FakeStream.made.at(-1)!;
      stream.comesUp();

      stream.opensAt('2026-09-08T10:00:04.000Z');
      await vi.advanceTimersByTimeAsync(0);

      expect(client.getQueryState(['snapshot', 'ws-work'])?.isInvalidated).toBe(false);
      expect(client.getQueryState(['snapshot', 'ws-home'])?.isInvalidated).toBe(true);
    });

    it('reads nothing when the account has never taken a change', async () => {
      open();
      client.setQueryData(['snapshot', 'ws-work'], heldAt(undefined));
      const stream = FakeStream.made.at(-1)!;
      stream.comesUp();

      stream.opensAt(undefined);
      await vi.advanceTimersByTimeAsync(0);

      expect(client.getQueryState(['snapshot', 'ws-work'])?.isInvalidated).toBe(false);
    });

    it('reads once more after the first read lands, if it lands short', async () => {
      open();
      let reads = 0;
      let land: (value: unknown) => void = () => {};
      client.setQueryData(['snapshot', 'ws-work'], heldAt('2026-09-08T10:00:01.000Z'));
      // Something showing the copy, as the page does, so a read is made and not only marked.
      const showing = new QueryObserver(client, {
        queryKey: ['snapshot', 'ws-work'],
        staleTime: Infinity,
        queryFn: () => {
          reads += 1;
          return reads === 1
            ? new Promise((resolve) => { land = resolve; })
            : Promise.resolve(heldAt('2026-09-08T10:00:04.000Z'));
        },
      });
      const stopShowing = showing.subscribe(() => {});
      const stream = FakeStream.made.at(-1)!;
      stream.comesUp();
      void client.refetchQueries({ queryKey: ['snapshot', 'ws-work'] });
      await vi.advanceTimersByTimeAsync(0);
      expect(reads).toBe(1);

      stream.opensAt('2026-09-08T10:00:04.000Z');
      await vi.advanceTimersByTimeAsync(0);
      expect(reads).toBe(1);
      land(heldAt('2026-09-08T10:00:02.000Z'));
      await vi.advanceTimersByTimeAsync(0);

      expect(reads).toBe(2);
      stopShowing();
    });
  });

  describe('a change you have already read is not read again', () => {
    /**
     * POC (own-event refetch): the tab that made a change has already read it
     * by the time its own event comes back, 0.2-3.0s later. What decides is
     * what the cache holds, never who sent the change - which is what lets this
     * skip a tab's own event without ever skipping somebody else's.
     */
    const heldAt = (upTo: string | undefined) => ({ items: [], upTo });

    it('does not re-read a workspace whose copy already has the change', async () => {
      open();
      client.setQueryData(['snapshot', 'ws-work'], heldAt('2026-09-08T10:00:05.000Z'));
      const stream = FakeStream.made.at(-1)!;
      stream.comesUp();

      stream.announces({
        type: 'snapshot_invalidated',
        workspaceId: 'ws-work',
        at: '2026-09-08T10:00:04.000Z',
      });
      await vi.advanceTimersByTimeAsync(0);

      expect(client.getQueryState(['snapshot', 'ws-work'])?.isInvalidated ?? false).toBe(false);
    });

    it('re-reads a workspace whose copy is older than the change', async () => {
      open();
      client.setQueryData(['snapshot', 'ws-work'], heldAt('2026-09-08T10:00:03.000Z'));
      const stream = FakeStream.made.at(-1)!;
      stream.comesUp();

      stream.announces({
        type: 'snapshot_invalidated',
        workspaceId: 'ws-work',
        at: '2026-09-08T10:00:04.000Z',
      });
      await vi.advanceTimersByTimeAsync(0);

      expect(client.getQueryState(['snapshot', 'ws-work'])?.isInvalidated ?? false).toBe(true);
    });

    /**
     * The workspaces you have are not what this reading describes, and they
     * cost 500 bytes. Skipping them on a current copy would leave a workspace
     * renamed elsewhere wearing its old name in the tabs - reachable with
     * nobody making a change in this tab at all, since a copy re-read when the
     * window is focused is enough.
     */
    it('re-reads the workspaces you have even when the workspace itself is skipped', async () => {
      open();
      client.setQueryData(['snapshot', 'ws-work'], heldAt('2026-09-08T10:00:05.000Z'));
      const stream = FakeStream.made.at(-1)!;
      stream.comesUp();

      stream.announces({
        type: 'snapshot_invalidated',
        workspaceId: 'ws-work',
        at: '2026-09-08T10:00:04.000Z',
      });
      await vi.advanceTimersByTimeAsync(0);

      expect(client.getQueryState(['workspaces'])?.isInvalidated ?? false).toBe(true);
    });

    /**
     * Every uncertainty re-reads, which is what the app does today anyway. A
     * copy that cannot say how current it is was held from before this was
     * sent, or belongs to an account that has never taken a change; a change
     * that cannot say when it happened comes from a server older than this
     * build.
     */
    it.each([
      ['the copy cannot say how current it is', heldAt(undefined), '2026-09-08T10:00:04.000Z'],
      [
        'the change does not say when it happened',
        heldAt('2026-09-08T10:00:05.000Z'),
        undefined,
      ],
    ])('re-reads when %s', async (_case, held, at) => {
      // A tab holding no copy at all is the same expression as the first row -
      // `held?.upTo` is undefined either way - which is why it is not a case of
      // its own. It had one, asserting on a spy because a workspace with no
      // entry cannot be asked of the cache; that assertion was on the calls
      // made rather than on what came of them, which F1 does not allow.
      open();
      client.setQueryData(['snapshot', 'ws-work'], held);
      const stream = FakeStream.made.at(-1)!;
      stream.comesUp();

      stream.announces({ type: 'snapshot_invalidated', workspaceId: 'ws-work', at });
      await vi.advanceTimersByTimeAsync(0);

      expect(client.getQueryState(['snapshot', 'ws-work'])?.isInvalidated ?? false).toBe(true);
    });

  });
});

describe('Connector management', () => {
  describe('a check ending re-reads the history of its connection and nothing else', () => {
    it.each([
      { situation: 'the connection it names', sourceAccountId: 'account-anna', reads: true },
      { situation: 'another connection', sourceAccountId: 'account-ada', reads: false },
    ])('an open history of $situation', async ({ sourceAccountId, reads }) => {
      open();
      client.setQueryData(['connectionHistory', 'ws-work', 'account-anna'], { lines: [] });
      client.setQueryData(['snapshot', 'ws-work'], { items: [] });
      const stream = FakeStream.made.at(-1)!;
      stream.comesUp();

      stream.announces({ type: 'connection_history_changed', workspaceId: 'ws-work', sourceAccountId });
      await vi.advanceTimersByTimeAsync(0);

      expect(client.getQueryState(['connectionHistory', 'ws-work', 'account-anna'])?.isInvalidated ?? false).toBe(reads);
      // It changes nothing the snapshot draws.
      expect(client.getQueryState(['snapshot', 'ws-work'])?.isInvalidated ?? false).toBe(false);
    });
  });
});

describe('Triage', () => {
  describe('the end of a rewrite under way is read from its announcement, one read for each open history showing one', () => {
    const pending = (attemptedAt: string) => ({ entries: [{ id: 'attempt-1', status: 'pending', looksAt: 'rewrite', attemptedAt }] });
    const watch = (itemId: string, read: ReturnType<typeof vi.fn>) => {
      const observer = new QueryObserver(client, { queryKey: ['rewriteHistory', 'item', itemId], queryFn: read as never, staleTime: Infinity });
      return observer.subscribe(() => {});
    };

    it.each([
      { situation: 'a rewrite under way', data: pending(new Date().toISOString()), reads: true },
      { situation: 'a rewrite pending for longer than it is read as under way', data: pending('2020-01-01T00:00:00.000Z'), reads: false },
      { situation: 'nothing pending', data: { entries: [] }, reads: false },
    ])('reads the history again for an announcement of a change this tab holds already where it shows $situation: $reads', async ({ data, reads }) => {
      open();
      // The Workspace's copy holds the change announced: this tab's own, so nothing else it shows needs reading for it.
      client.setQueryData(['snapshot', 'ws-work'], { upTo: '2026-09-08T10:00:05.000Z' });
      const read = vi.fn(async () => data);
      const stop = watch('item-1', read);
      await vi.advanceTimersByTimeAsync(0);
      read.mockClear();
      const stream = FakeStream.made.at(-1)!;
      stream.comesUp();

      stream.announces({ type: 'snapshot_invalidated', workspaceId: 'ws-work', at: '2026-09-08T10:00:04.000Z' });
      await vi.advanceTimersByTimeAsync(0);

      expect(read).toHaveBeenCalledTimes(reads ? 1 : 0);
      stop();
    });

    it.each([
      { situation: 'a rewrite pending for longer than it is read as under way', data: pending('2020-01-01T00:00:00.000Z') },
      { situation: 'nothing pending', data: { entries: [] } },
    ])('reads the history again for a change made elsewhere where it shows $situation, as a rewrite asked there reads Rewriting… here', async ({ data }) => {
      open();
      const read = vi.fn(async () => data);
      const stop = watch('item-1', read);
      await vi.advanceTimersByTimeAsync(0);
      read.mockClear();
      const stream = FakeStream.made.at(-1)!;
      stream.comesUp();

      stream.announces({ type: 'snapshot_invalidated', workspaceId: 'ws-work', at: '2026-09-08T10:00:04.000Z' });
      await vi.advanceTimersByTimeAsync(0);

      expect(read).toHaveBeenCalledTimes(1);
      stop();
    });

    it('reads again a history being read, since that read began before the rewrite ended', async () => {
      open();
      let release: () => void = () => {};
      const read = vi.fn(() => new Promise((resolve) => (release = () => resolve({ entries: [] }))));
      // A history already held, read again when its form opens: the read on its way began before the rewrite ended.
      client.setQueryData(['rewriteHistory', 'item', 'item-1'], { entries: [] });
      const stop = new QueryObserver(client, { queryKey: ['rewriteHistory', 'item', 'item-1'], queryFn: read as never, staleTime: 0 }).subscribe(() => {});
      await vi.advanceTimersByTimeAsync(0);
      expect(read).toHaveBeenCalledTimes(1);
      const stream = FakeStream.made.at(-1)!;
      stream.comesUp();

      stream.announces({ type: 'snapshot_invalidated', workspaceId: 'ws-work', at: '2026-09-08T10:00:04.000Z' });
      await vi.advanceTimersByTimeAsync(0);

      expect(read).toHaveBeenCalledTimes(2);
      release();
      stop();
    });
  });
});

describe('Agents', () => {
  describe('an announcement of a kind this tab does not know changes nothing', () => {
    it('ignores an announcement of a kind it does not know, as a tab from before this one does with this', async () => {
      open();
      const stream = FakeStream.made.at(-1)!;
      stream.comesUp();

      stream.announces({ type: 'something_a_later_server_announces', workspaceId: 'ws-work' });
      await vi.advanceTimersByTimeAsync(0);

      expect(client.getQueryState(['snapshot', 'ws-work'])?.isInvalidated ?? false).toBe(false);
      expect(client.getQueryState(['workspaces'])?.isInvalidated ?? false).toBe(false);
    });
  });
});
