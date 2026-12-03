import 'fake-indexeddb/auto';
import { IDBFactory } from 'fake-indexeddb';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, cleanup, renderHook } from '@testing-library/react';
import type { ReactNode } from 'react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import type { WorkspaceSnapshot } from '@cockpit/shared';
import { changes } from '../../src/api/changes';
import { CommandRefused } from '../../src/api/client';
import { NOTHING_HEARD, needsWords, stateOf, whatGoesBack, type OutboxEntry } from '../../src/captureOutbox';
import {
  CaptureOutbox,
  OutboxProvider,
  browserOutboxStore,
  inTabLock,
  useSendingCaptures,
  type Lock,
  type OutboxNews,
  type OutboxStore,
  type Sender,
} from '../../src/captureOutboxSender';
import { pageIsFrozen } from '../../src/onDeviceStore';
import { deviceIsIn } from './support/timeZone';

/**
 * F1: the outbox against a fake IndexedDB, and a fake of the server at the API
 * client's edge - so "reloaded" is a second outbox opening the same stored
 * entries, and "one Item" is what the fake server ends up holding. The rules
 * deciding which capture goes and what an answer means are L1, in
 * tests/unit/captureOutbox.test.ts; the form is
 * tests/unit/components/CaptureNote.test.tsx; that the server applies a
 * repeated capture once is its own (`commandAlreadyApplied`), and that a file
 * uploaded twice under one attachment id stays one attachment is
 * apps/api/tests/integration/http/attachments.test.ts.
 */

/**
 * The server as far as a capture can tell. It makes an Item for every capture
 * it has not seen *by its command id* - so a capture resent under a new id
 * would really make two.
 */
function aServer() {
  const server = {
    reachable: true,
    online: true,
    /** Applies the next capture, then loses the answer on the way back. */
    losesNextAnswer: false,
    uploadsReachable: true,
    /** The note the server refuses, by what it says, and why. */
    refuseCapture: null as { message: string; because: Error } | null,
    refuseFile: null as string | null,
    items: new Map<string, { itemId: string; message: string; issuedAt: string; timeZone?: string | undefined; named?: string[] }>(),
    /** Notes added to Items, by command id, as the server holds them. */
    additions: new Map<string, { itemId: string; message: string }>(),
    /** What the server answers an addition with, where it does not take it. */
    refuseAddition: null as Error | null,
    /** Every note that reached it, capture or addition, in the order it arrived. */
    arrivals: [] as string[],
    attachments: new Map<string, { itemId: string; name: string; text: string }>(),
    captureOrder: [] as string[],
    captureCalls: 0,
    /** Captures reach the server, though transcriptions may. */
    capturesReachable: true,
    /** Why the transcriber turns a recording down, where it does. */
    transcriptionRefused: null as Error | null,
    transcribeCalls: 0,
    /** The language each recording was sent with, in order; undefined for none named. */
    transcribedIn: [] as (string | undefined)[],
    /** Transcriptions that came back with words. */
    transcribed: 0,
    /** Looked at as each capture arrives: what the phone still holds then. */
    atCapture: null as (() => Promise<void>) | null,
    inFlight: 0,
    mostAtOnce: 0,
    sender: null as unknown as Sender,
  };
  server.sender = {
    capture: async (payload) => {
      server.captureCalls += 1;
      server.inFlight += 1;
      server.mostAtOnce = Math.max(server.mostAtOnce, server.inFlight);
      try {
        await new Promise((resolve) => setImmediate(resolve));
        if (!server.reachable || !server.capturesReachable) throw new TypeError('Failed to fetch');
        await server.atCapture?.();
        if (server.refuseCapture?.message === payload.message) throw server.refuseCapture.because;
        const applied = !server.items.has(payload.commandId);
        if (applied) {
          server.items.set(payload.commandId, {
            itemId: payload.itemId,
            message: payload.message,
            issuedAt: payload.issuedAt,
            timeZone: payload.timeZone,
            ...(payload.files ? { named: payload.files.map((file) => file.name) } : {}),
          });
          server.captureOrder.push(payload.message);
          server.arrivals.push(payload.message);
        }
        if (server.losesNextAnswer) {
          server.losesNextAnswer = false;
          throw new TypeError('Failed to fetch');
        }
        return { ok: true, applied };
      } finally {
        server.inFlight -= 1;
      }
    },
    append: async (payload) => {
      await new Promise((resolve) => setImmediate(resolve));
      if (!server.reachable) throw new TypeError('Failed to fetch');
      if (server.refuseAddition) throw server.refuseAddition;
      const applied = !server.additions.has(payload.commandId);
      if (applied) {
        server.additions.set(payload.commandId, { itemId: payload.itemId, message: payload.message });
        server.arrivals.push(payload.message);
      }
      return { ok: true, applied };
    },
    upload: async ({ itemId, attachmentId, file }) => {
      if (!server.reachable || !server.uploadsReachable) throw new TypeError('Failed to fetch');
      if (server.refuseFile === file.name) {
        throw new CommandRefused(415, `"${file.name}" is not a kind of file Cockpit accepts.`);
      }
      server.attachments.set(attachmentId, { itemId, name: file.name, text: await file.text() });
      return { ok: true, applied: true };
    },
    // The stand-in hears whatever the recording's bytes spell.
    transcribe: async (recording, _signal, language) => {
      server.transcribeCalls += 1;
      server.transcribedIn.push(language);
      await new Promise((resolve) => setImmediate(resolve));
      if (!server.reachable) throw new TypeError('Failed to fetch');
      if (server.transcriptionRefused) throw server.transcriptionRefused;
      server.transcribed += 1;
      return recording.text();
    },
  };
  return server;
}

type Server = ReturnType<typeof aServer>;

/** One tab's outbox, over the IndexedDB every tab of this browser shares. */
function aTab(
  server: Server,
  {
    lock = inTabLock(),
    owner = 'user-ada' as string | null,
    store = browserOutboxStore(),
    announce = undefined as ((news: OutboxNews) => void) | undefined,
    sender = server.sender,
    frozen = undefined as (() => boolean) | undefined,
  } = {},
) {
  const outbox = new CaptureOutbox({
    store,
    sender,
    lock,
    online: () => server.online,
    timeoutMs: 1_000,
    ...(announce ? { announce } : {}),
    ...(frozen ? { frozen } : {}),
  });
  outbox.signedInAs(owner);
  return outbox;
}

/** Lets every pending IndexedDB and send step run, without touching any timer. */
async function settled() {
  for (let i = 0; i < 300; i++) await new Promise((resolve) => setImmediate(resolve));
}

/** Ids in the order they were made, as the app's own are. */
let made = 0;
const capture = (message: string, files: File[] = []) => ({
  id: `item-${String((made += 1)).padStart(6, '0')}`,
  message,
  typeId: 'type-task',
  workspaceId: 'ws-work',
  decided: true,
  files: files.map((file) => ({ id: crypto.randomUUID(), file })),
});

/**
 * A note added to the Item `to` with **Add to this** (issue 1640). Its id sorts
 * after the capture made before it, since two kept in the same millisecond are
 * sent in id order; in the app a later Capture press keeps it a millisecond or
 * more after.
 */
const addition = (to: string, message: string, files: File[] = []) => ({
  id: `item-${String((made += 1)).padStart(6, '0')}-addition`,
  appendTo: to,
  message,
  workspaceId: 'ws-work',
  decided: true,
  files: files.map((file) => ({ id: crypto.randomUUID(), file })),
});

/** A note spoken in the Car view: its recording, whose bytes the stand-in transcriber reads back as `words`. */
const spoken = (words: string) => ({
  id: `item-${String((made += 1)).padStart(6, '0')}`,
  typeId: 'type-task',
  workspaceId: 'ws-work',
  decided: false,
  recording: new Blob([words], { type: 'audio/webm' }),
  seconds: 4,
});

const photo = (name = 'photo.png', text = 'photo-bytes') => new File([text], name, { type: 'image/png' });

/** The app's shell, sending for `owner`, with this outbox - which is how a page is opened. */
function anOpenApp(outbox: CaptureOutbox, owner = 'user-ada') {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  const wrapper = ({ children }: { children: ReactNode }) => (
    <QueryClientProvider client={client}>
      <OutboxProvider value={outbox}>{children}</OutboxProvider>
    </QueryClientProvider>
  );
  const app = renderHook(({ who }) => useSendingCaptures(who), { wrapper, initialProps: { who: owner } });
  return { client, app };
}

const messages = (server: Server) => [...server.items.values()].map((item) => item.message);

beforeEach(() => {
  // A browser of its own for every case: nothing stored by the last one.
  globalThis.indexedDB = new IDBFactory();
});

afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
  // The tab's queue is the app's own, so a capture one case landed would be drawn in the next.
  changes.forgetAnswered();
});

describe('Offline', () => {
  describe('a waiting capture goes out as soon as it can, oldest first, with the time it was captured', () => {
    it.each([
      {
        situation: 'the connection comes back',
        trigger: async () => window.dispatchEvent(new Event('online')),
      },
      {
        situation: 'the tab comes back into view',
        trigger: async () => {
          Object.defineProperty(document, 'visibilityState', { value: 'visible', configurable: true });
          document.dispatchEvent(new Event('visibilitychange'));
        },
      },
      {
        situation: 'another request of the app’s succeeds',
        trigger: async (client: QueryClient) => {
          await client.fetchQuery({ queryKey: ['workspaces'], queryFn: () => Promise.resolve([]) });
        },
      },
    ])('is sent when $situation', async ({ trigger }) => {
      const server = aServer();
      server.reachable = false;
      const outbox = aTab(server, { owner: null });
      const { client } = anOpenApp(outbox);
      await outbox.add(capture('Ring the plumber'));
      await settled();
      expect(messages(server)).toEqual([]);

      server.reachable = true;
      await act(async () => {
        await trigger(client);
        await settled();
      });

      expect(messages(server)).toEqual(['Ring the plumber']);
    });

    it('is sent when the app is opened with one waiting', async () => {
      const server = aServer();
      server.reachable = false;
      await aTab(server).add(capture('Ring the plumber'));
      await settled();

      server.reachable = true;
      anOpenApp(aTab(server, { owner: null }));
      await act(settled);

      expect(messages(server)).toEqual(['Ring the plumber']);
    });

    it('takes the older waiting ones with it when a new capture is made', async () => {
      const server = aServer();
      server.reachable = false;
      const outbox = aTab(server);
      await outbox.add(capture('First'));
      await outbox.add(capture('Second'));
      await settled();

      server.reachable = true;
      await outbox.add(capture('Third'));
      await settled();

      expect(server.captureOrder).toEqual(['First', 'Second', 'Third']);
    });

    it('with no event at all, is sent on the backoff: 30s, then a minute', async () => {
      vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
      const server = aServer();
      server.reachable = false;
      const outbox = aTab(server);
      await outbox.add(capture('Ring the plumber'));
      await settled();

      // The first wait: still unreachable when it ends, so the next is longer.
      const attempted = server.captureCalls;
      await vi.advanceTimersByTimeAsync(29_000);
      await settled();
      expect(server.captureCalls).toBe(attempted);
      await vi.advanceTimersByTimeAsync(1_000);
      await settled();
      expect(server.captureCalls).toBe(attempted + 1);
      server.reachable = true;
      await vi.advanceTimersByTimeAsync(59_000);
      await settled();
      expect(messages(server)).toEqual([]);

      await vi.advanceTimersByTimeAsync(1_000);
      await settled();
      expect(messages(server)).toEqual(['Ring the plumber']);
    });

    it('makes no attempt while the browser says it is offline', async () => {
      const server = aServer();
      server.online = false;
      const outbox = aTab(server);

      await outbox.add(capture('Ring the plumber'));
      await outbox.send();
      await settled();

      expect(server.captureCalls).toBe(0);
      expect(outbox.getShown()).toHaveLength(1);
    });

    it('goes in the order they were captured, three waiting', async () => {
      const server = aServer();
      server.reachable = false;
      const outbox = aTab(server);
      for (const message of ['One', 'Two', 'Three']) await outbox.add(capture(message));
      await settled();

      server.reachable = true;
      await outbox.send();
      await settled();

      expect(server.captureOrder).toEqual(['One', 'Two', 'Three']);
      expect(outbox.getShown()).toEqual([]);
    });

    it('carries the time it was captured, sent an hour late', async () => {
      vi.useFakeTimers({ toFake: ['Date'] });
      vi.setSystemTime(new Date('2026-10-01T08:00:00.000Z'));
      const server = aServer();
      server.reachable = false;
      const outbox = aTab(server);
      await outbox.add(capture('Ring the plumber'));
      await settled();

      vi.setSystemTime(new Date('2026-10-01T09:00:00.000Z'));
      server.reachable = true;
      await outbox.send();
      await settled();

      expect([...server.items.values()][0]?.issuedAt).toBe('2026-10-01T08:00:00.000Z');
    });
  });

  /**
   * "Read a due date you say when you capture, on your own calendar" (issue
   * 1077): the device's time zone is kept with the capture, so a note made in
   * Brussels and sent after landing in New York is still read in Brussels.
   */
  describe('a waiting capture carries the time zone it was captured in, not the one it is sent from', () => {
    it.each([
      { situation: 'a typed note', keep: (outbox: CaptureOutbox) => outbox.add(capture('Ring the plumber')) },
      { situation: 'a spoken note', keep: (outbox: CaptureOutbox) => outbox.addRecorded(spoken('Ring the plumber')) },
    ])('for $situation', async ({ keep }) => {
      const server = aServer();
      server.reachable = false;
      const outbox = aTab(server, { owner: null });
      anOpenApp(outbox);
      deviceIsIn('Europe/Brussels');
      await keep(outbox);
      await settled();

      deviceIsIn('America/New_York');
      server.reachable = true;
      await act(async () => {
        window.dispatchEvent(new Event('online'));
        await settled();
      });

      expect([...server.items.values()].map((item) => item.timeZone)).toEqual(['Europe/Brussels']);
    });
  });
  describe('a capture becomes one Item however many times it is sent', () => {
    it('is removed once a resend is told it was already applied, after the first answer was lost', async () => {
      const server = aServer();
      server.losesNextAnswer = true;
      const outbox = aTab(server);
      await settled();
      await outbox.add(capture('Ring the plumber'));
      await settled();
      expect(outbox.getShown()).toHaveLength(1);

      await outbox.send();
      await settled();

      expect(messages(server)).toEqual(['Ring the plumber']);
      expect(server.captureCalls).toBe(2);
      expect(outbox.getShown()).toEqual([]);
    });

    it('is sent by one tab at a time when two are open and both try', async () => {
      const server = aServer();
      server.reachable = false;
      // What Web Locks gives every tab of a browser: one lock between them.
      const acrossTabs: Lock = inTabLock();
      const first = aTab(server, { lock: acrossTabs });
      const second = aTab(server, { lock: acrossTabs });
      await first.add(capture('Ring the plumber'));
      await settled();

      server.reachable = true;
      server.captureCalls = 0;
      await Promise.all([first.send(), second.send()]);
      await settled();

      expect(messages(server)).toEqual(['Ring the plumber']);
      expect(server.captureCalls).toBe(1);
      expect(server.mostAtOnce).toBe(1);
    });
  });

  describe('a write that does not finish says which step it is stuck at', () => {
    it('names storing it', async () => {
      const real = browserOutboxStore();
      const outbox = aTab(aServer(), { store: { ...real, put: () => new Promise<never>(() => {}) } });
      const note = capture('Ring the plumber');

      void outbox.add(note).catch(() => {});
      await settled();

      expect(outbox.keepingStep(note.id)).toBe('store');
    });

    it('is kept once stored, however long reading it back takes', async () => {
      const real = browserOutboxStore();
      let hanging = false;
      const outbox = aTab(aServer(), { store: { ...real, all: () => (hanging ? new Promise<never>(() => {}) : real.all()) } });
      await settled();
      hanging = true;
      const note = capture('Ring the plumber');

      await expect(outbox.add(note)).resolves.toBeUndefined();
    });

    it('names nothing once the write has finished', async () => {
      const outbox = aTab(aServer());
      const note = capture('Ring the plumber');

      await outbox.add(note);

      expect(outbox.keepingStep(note.id)).toBeUndefined();
    });

    it('keeps a try again\'s step when the write it replaced settles later', async () => {
      const real = browserOutboxStore();
      const release: (() => void)[] = [];
      let first = true;
      const store: OutboxStore = {
        ...real,
        put: (entry) => {
          if (!first) return new Promise<never>(() => {});
          first = false;
          return new Promise<void>((resolve) => release.push(() => void real.put(entry).then(resolve)));
        },
      };
      const outbox = aTab(aServer(), { store });
      const note = capture('Ring the plumber');
      void outbox.add(note).catch(() => {});
      await settled();
      void outbox.add(note).catch(() => {});
      await settled();

      release[0]!();
      await settled();

      expect(outbox.keepingStep(note.id)).toBe('store');
    });
  });

  describe('a tab that dies mid-send leaves a capture the next tab finishes', () => {
    it('clears one that landed whole but was never forgotten, without sending it again', async () => {
      const server = aServer();
      const store = browserOutboxStore();
      await store.put({
        v: 1,
        id: 'item-landed',
        owner: 'user-ada',
        commandId: 'command-landed',
        capturedAt: '2026-10-01T08:00:00.000Z',
        workspaceId: 'ws-work',
        decided: true,
        message: 'tes',
        typeId: 'type-task',
        files: [],
        landed: true,
        refused: null,
      });

      const outbox = aTab(server, { owner: null });
      outbox.signedInAs('user-ada');
      await settled();

      expect(outbox.getShown()).toEqual([]);
      expect(await store.all()).toEqual([]);
      expect(server.captureCalls).toBe(0);
    });

    /**
     * Storage that fails on its `dies`th write or delete of the capture, as a
     * frozen tab does between two steps; the capture is one note and one file.
     */
    it.each([
      { situation: 'before the note is marked landed', dies: 2 },
      { situation: 'before the file is marked landed', dies: 3 },
      { situation: 'before the finished capture is forgotten', dies: 4 },
    ])('converges on one Item, one attachment and an empty outbox, dying $situation', async ({ dies }) => {
      const server = aServer();
      const real = browserOutboxStore();
      let writes = 0;
      const dyingStore: OutboxStore = {
        all: () => real.all(),
        put: async (entry) => {
          if ((writes += 1) === dies) throw new Error('the tab was frozen');
          return real.put(entry);
        },
        remove: async (id) => {
          if ((writes += 1) === dies) throw new Error('the tab was frozen');
          return real.remove(id);
        },
      };
      const first = aTab(server, { store: dyingStore });
      await first.add(capture('Receipts', [photo()]));
      await settled();
      first.stop();

      const next = aTab(server, { owner: null });
      next.signedInAs('user-ada');
      await next.send();
      await settled();

      expect(messages(server)).toEqual(['Receipts']);
      expect([...server.attachments.values()].map((one) => one.name)).toEqual(['photo.png']);
      expect(next.getShown()).toEqual([]);
      expect(await real.all()).toEqual([]);
      next.stop();
    });
  });

  describe('files captured with a note wait with it, and attach once it lands', () => {
    it('keeps both files of a note captured offline across a reload, and attaches them once it lands', async () => {
      const server = aServer();
      server.reachable = false;
      await aTab(server).add(capture('Receipts', [photo('one.png', 'first'), photo('two.png', 'second')]));
      await settled();

      const reopened = aTab(server);
      await settled();
      expect(reopened.getShown()[0]?.files.map((file) => file.name)).toEqual(['one.png', 'two.png']);

      server.reachable = true;
      await reopened.send();
      await settled();

      const attached = [...server.attachments.values()];
      expect(attached.map(({ name, text }) => [name, text])).toEqual([
        ['one.png', 'first'],
        ['two.png', 'second'],
      ]);
      const [item] = [...server.items.values()];
      expect(attached.every((one) => one.itemId === item?.itemId)).toBe(true);
    });

    it('sends a capture holding only a file once online, naming the file with no words, and attaches the file', async () => {
      const server = aServer();
      server.reachable = false;
      await aTab(server).add(capture('', [photo('Screenshot_20261203-142210.png', 'pixels')]));
      await settled();

      const reopened = aTab(server);
      await settled();
      expect(reopened.getShown()).toHaveLength(1);
      expect(server.items.size).toBe(0);

      server.reachable = true;
      await reopened.send();
      await settled();

      const [item] = [...server.items.values()];
      expect(server.items.size).toBe(1);
      expect(item?.message).toBe('');
      expect(item?.named).toEqual(['Screenshot_20261203-142210.png']);
      expect([...server.attachments.values()].map(({ name, text }) => [name, text])).toEqual([['Screenshot_20261203-142210.png', 'pixels']]);
      expect(reopened.getShown()).toEqual([]);
    });

    it('keeps a file waiting when its upload fails on the network, without making the note again', async () => {
      const server = aServer();
      server.uploadsReachable = false;
      const outbox = aTab(server);
      await outbox.add(capture('Receipts', [photo()]));
      await settled();

      const [waiting] = outbox.getShown();
      expect(waiting?.landed).toBe(true);
      expect(stateOf(waiting!)).toEqual({ waiting: true });

      server.uploadsReachable = true;
      await outbox.send();
      await settled();

      expect(server.captureCalls).toBe(1);
      expect([...server.attachments.values()].map((one) => one.name)).toEqual(['photo.png']);
      expect(outbox.getShown()).toEqual([]);
    });

    it('names a refused file as not sent, while the note and the other files stand', async () => {
      const server = aServer();
      server.refuseFile = 'bad.png';
      const outbox = aTab(server);
      await outbox.add(capture('Receipts', [photo('bad.png'), photo('good.png')]));
      await settled();

      expect(messages(server)).toEqual(['Receipts']);
      expect([...server.attachments.values()].map((one) => one.name)).toEqual(['good.png']);
      const [entry] = outbox.getShown();
      expect(stateOf(entry!)).toEqual({
        waiting: false,
        notSent: '"bad.png" is not a kind of file Cockpit accepts.',
      });
    });
  });

  describe('a refused capture does not hold back the ones behind it', () => {
    it('still sends the later ones', async () => {
      const server = aServer();
      server.reachable = false;
      const outbox = aTab(server);
      await outbox.add(capture('Into a deleted workspace'));
      await outbox.add(capture('Fine'));
      await settled();

      server.reachable = true;
      server.refuseCapture = {
        message: 'Into a deleted workspace',
        because: new CommandRefused(404, 'workspace ws-work not found'),
      };
      await outbox.send();
      await settled();

      expect(messages(server)).toEqual(['Fine']);
      expect(outbox.getShown().map((entry: OutboxEntry) => [entry.message, stateOf(entry)])).toEqual([
        ['Into a deleted workspace', { waiting: false, notSent: 'workspace ws-work not found' }],
      ]);
    });
  });

  describe('a note added to an Item waits with the captures, goes behind the one it adds to, and is told apart from them', () => {
    it('goes after the capture it adds to, never before it, when both waited', async () => {
      const server = aServer();
      server.reachable = false;
      const outbox = aTab(server);
      const first = capture('Ring the plumber');
      await outbox.add(first);
      await outbox.add(addition(first.id, 'about the boiler'));
      await settled();
      expect(server.arrivals).toEqual([]);

      server.reachable = true;
      await outbox.send();
      await settled();

      expect(server.arrivals).toEqual(['Ring the plumber', 'about the boiler']);
      expect([...server.additions.values()]).toEqual([{ itemId: first.id, message: 'about the boiler' }]);
      expect(outbox.getShown()).toEqual([]);
    });

    it('stays waiting while the capture it adds to cannot be sent, however often it is tried', async () => {
      const server = aServer();
      const outbox = aTab(server);
      const first = capture('Ring the plumber');
      server.capturesReachable = false;
      await outbox.add(first);
      await outbox.add(addition(first.id, 'about the boiler'));
      await outbox.send();
      await settled();

      expect(server.arrivals).toEqual([]);
      expect(outbox.getShown().map((entry) => [entry.message, stateOf(entry)])).toEqual([
        ['Ring the plumber', { waiting: true }],
        ['about the boiler', { waiting: true }],
      ]);
      outbox.stop();
    });

    it('puts its files on the Item it is added to', async () => {
      const server = aServer();
      const outbox = aTab(server);
      await outbox.add(addition('item-landed', 'the receipt', [photo('receipt.png', 'receipt-bytes')]));
      await settled();

      expect([...server.attachments.values()]).toEqual([{ itemId: 'item-landed', name: 'receipt.png', text: 'receipt-bytes' }]);
    });

    it.each([
      {
        situation: 'the server is failing',
        outcome: 'it stays waiting',
        answer: new CommandRefused(503, 'Try again later'),
        state: { waiting: true },
      },
      {
        situation: 'the Item it adds to is gone or dismissed',
        outcome: 'it shows as not sent, saying why',
        answer: new CommandRefused(404, 'The item this was added to is gone or dismissed, so it was not added.'),
        state: { waiting: false, notSent: 'The item this was added to is gone or dismissed, so it was not added.' },
      },
    ])('when $situation, $outcome', async ({ answer, state }) => {
      const server = aServer();
      server.refuseAddition = answer;
      const outbox = aTab(server);
      await outbox.add(addition('item-landed', 'about the boiler'));
      await outbox.send();
      await settled();

      expect(outbox.getShown().map(stateOf)).toEqual([state]);
      outbox.stop();
    });

    it('is tried again once a failing server answers, and lands once', async () => {
      vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
      const server = aServer();
      server.refuseAddition = new CommandRefused(503, 'Try again later');
      const outbox = aTab(server);
      await outbox.add(addition('item-landed', 'about the boiler'));
      await settled();

      server.refuseAddition = null;
      await vi.advanceTimersByTimeAsync(30_000);
      await settled();

      expect([...server.additions.values()]).toEqual([{ itemId: 'item-landed', message: 'about the boiler' }]);
      expect(outbox.getShown()).toEqual([]);
      outbox.stop();
    });
  });

  describe('waiting captures belong to whoever captured them', () => {
    it('is neither sent nor shown while somebody else is signed in, and is sent once its owner is back', async () => {
      const server = aServer();
      server.reachable = false;
      const outbox = aTab(server, { owner: null });
      const { app } = anOpenApp(outbox, 'user-ada');
      await outbox.add(capture('Ring the plumber'));
      await settled();

      server.reachable = true;
      act(() => app.rerender({ who: 'user-bob' }));
      await settled();
      expect(messages(server)).toEqual([]);
      expect(outbox.getShown()).toEqual([]);
      expect(outbox.hasWaiting()).toBe(false);

      act(() => app.rerender({ who: 'user-ada' }));
      await settled();
      expect(messages(server)).toEqual(['Ring the plumber']);
    });
  });

  /**
   * A send abandoned for taking too long is stopped, not left running beside
   * its own retry - the difference between one upload and a pile of them on a
   * phone's connection.
   */
  describe('a send given up on is stopped, and a file gets longer the bigger it is', () => {
    it('aborts a capture that hangs past its time, and keeps it waiting', async () => {
      const server = aServer();
      const signals: AbortSignal[] = [];
      server.sender.capture = (_payload, signal) => {
        signals.push(signal);
        return new Promise(() => {});
      };
      const outbox = aTab(server);
      await settled();

      await outbox.add(capture('Ring the plumber'));
      await new Promise((resolve) => setTimeout(resolve, 1_100));
      await settled();

      expect(signals).toHaveLength(1);
      expect(signals[0]!.aborted).toBe(true);
      expect(stateOf(outbox.getShown()[0]!)).toEqual({ waiting: true });
      outbox.stop();
    });

    it('lets a file that is slow but getting through finish, where the note would have been given up on', async () => {
      vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
      const server = aServer();
      const signals: AbortSignal[] = [];
      server.sender.upload = ({ file, signal }) => {
        signals.push(signal);
        // Three seconds for 300KB, against the note's one (`aTab`).
        return new Promise((resolve) =>
          setTimeout(() => {
            server.attachments.set('slow', { itemId: 'item', name: file.name, text: '' });
            resolve({ ok: true, applied: true });
          }, 3_000),
        );
      };
      const outbox = aTab(server);
      await outbox.add(capture('Receipts', [photo('scan.png', 'x'.repeat(300 * 1024))]));
      await settled();

      await vi.advanceTimersByTimeAsync(3_000);
      await settled();

      expect(signals[0]!.aborted).toBe(false);
      expect([...server.attachments.values()].map((one) => one.name)).toEqual(['scan.png']);
      expect(outbox.getShown()).toEqual([]);
    });
  });

  describe('a confirmed sign-out loses waiting captures for good, even mid-send', () => {
    it.each([
      { situation: 'the server refuses the note it was sending', answer: 'refused' as const },
      { situation: 'the note lands with a file still to go', answer: 'landed' as const },
    ])('stays gone when $situation', async ({ answer }) => {
      const server = aServer();
      let answerNow: () => void = () => {};
      server.sender.capture = (_payload, signal) =>
        new Promise((resolve, reject) => {
          answerNow = () =>
            answer === 'refused'
              ? reject(new CommandRefused(404, 'workspace ws-work not found'))
              : resolve({ ok: true, applied: true });
          // A send that ignores being stopped, the worst case for the lock.
          void signal;
        });
      server.uploadsReachable = false;
      const outbox = aTab(server);
      await settled();
      await outbox.add(capture('Ring the plumber', [photo()]));
      await settled();

      // The answer arrives only after the discard has had every chance to run.
      const discarding = outbox.discardAll();
      await settled();
      answerNow();
      await discarding;
      await settled();

      expect(await browserOutboxStore().all()).toEqual([]);
      expect(outbox.getShown()).toEqual([]);
    });

    it('does not wait on another tab that is still sending', async () => {
      const server = aServer();
      // Never answers, until it is stopped.
      server.sender.capture = (_payload, signal) =>
        new Promise((_, reject) => signal.addEventListener('abort', () => reject(new TypeError('aborted'))));
      // One lock between the two, as Web Locks are across tabs.
      const lock = inTabLock();
      const other = aTab(server, { lock });
      const here = aTab(server, { lock, announce: (news) => other.heard(news) });
      await settled();
      await other.add(capture('Ring the plumber'));
      await settled();

      let signedOut = false;
      const discarding = here.discardAll().then(() => (signedOut = true));
      await settled();

      expect(signedOut).toBe(true);
      await discarding;
      expect(await browserOutboxStore().all()).toEqual([]);
    });
  });

  describe('what is shown is the latest read of what is kept', () => {
    it('does not let an earlier read that finishes late replace a later one', async () => {
      const kept = browserOutboxStore();
      const held: (() => void)[] = [];
      let slowNext = false;
      const store: OutboxStore = {
        ...kept,
        all: async () => {
          const read = await kept.all();
          if (slowNext) {
            slowNext = false;
            await new Promise<void>((resolve) => held.push(resolve));
          }
          return read;
        },
      };
      const server = aServer();
      server.online = false;
      const outbox = aTab(server, { store });
      await settled();
      await outbox.add(capture('Ring the plumber'));
      await settled();

      slowNext = true;
      const early = outbox.refresh();
      await settled();
      await kept.remove(outbox.getShown()[0]!.id);
      await outbox.refresh();
      held.forEach((resolve) => resolve());
      await early;

      expect(outbox.getShown()).toEqual([]);
    });
  });

  describe('another tab with Capture open hears that a capture landed', () => {
    it('is told it landed whole, so it can show its time', async () => {
      const server = aServer();
      const elsewhere = aTab(server);
      const heard: string[] = [];
      elsewhere.onLanding(({ kind, entry }) => heard.push(`${kind}: ${entry.message}`));
      const sending = aTab(server, { announce: (news) => elsewhere.heard(news) });
      await settled();

      await sending.add(capture('Ring the plumber'));
      await settled();

      expect(heard).toEqual(['whole: Ring the plumber']);
    });
  });

  describe('another request getting through sends only what waits for want of any answer', () => {
    it.each([
      { situation: 'there was no answer at all', failure: () => new TypeError('Failed to fetch'), sends: true },
      {
        situation: 'the server answered too many at once',
        failure: () => new CommandRefused(429, 'slow down'),
        sends: false,
      },
      {
        situation: 'the server answered with an error',
        failure: () => new CommandRefused(503, 'capture_item failed: 503'),
        sends: false,
      },
    ])('sends again when $situation: $sends', async ({ failure, sends }) => {
      const server = aServer();
      let failing = true;
      const answering = server.sender.capture;
      server.sender.capture = (payload, signal) =>
        failing ? Promise.reject(failure()) : answering(payload, signal);
      const outbox = aTab(server, { owner: null });
      const { client } = anOpenApp(outbox);
      await outbox.add(capture('Ring the plumber'));
      await settled();

      failing = false;
      await act(async () => {
        await client.fetchQuery({ queryKey: ['workspaces'], queryFn: () => Promise.resolve([]) });
        await settled();
      });

      expect(messages(server)).toEqual(sends ? ['Ring the plumber'] : []);
      outbox.stop();
    });
  });

  describe('a note spoken without a connection becomes an Item once its recording can be transcribed', () => {
    it.each([
      {
        situation: 'the connection comes back',
        meanwhile: () => undefined,
        kept: { message: '', transcribed: false },
      },
      {
        situation: 'the transcription fails again first',
        meanwhile: (server: Server) => {
          server.reachable = true;
          server.transcriptionRefused = new CommandRefused(503, 'transcribing failed: 503');
        },
        kept: { message: '', transcribed: false },
      },
      {
        situation: 'it is transcribed, but the capture goes unanswered first',
        meanwhile: (server: Server) => {
          server.reachable = true;
          server.capturesReachable = false;
        },
        kept: { message: 'Ring the plumber', transcribed: true },
      },
    ])('$situation', async ({ meanwhile, kept }) => {
      const server = aServer();
      server.reachable = false;
      const store = browserOutboxStore();
      const outbox = aTab(server, { store });
      expect(await outbox.addRecorded(spoken('Ring the plumber'))).toBe('waiting');
      await settled();
      meanwhile(server);
      await outbox.send();
      await settled();

      const [waiting] = outbox.getShown();
      expect({ message: waiting?.message, transcribed: waiting?.recording?.transcribed }).toEqual(kept);
      expect(messages(server)).toEqual([]);

      let heldAtCapture: unknown[] = [];
      server.atCapture = async () => {
        heldAtCapture = await store.all();
      };
      Object.assign(server, { reachable: true, capturesReachable: true, transcriptionRefused: null });
      await outbox.send();
      await settled();

      expect(messages(server)).toEqual(['Ring the plumber']);
      expect(server.transcribed).toBe(1);
      // The recording went only once the capture was answered.
      expect(heldAtCapture.map((one) => (one as OutboxEntry).recording?.bytes.byteLength)).toEqual([16]);
      expect(await store.all()).toEqual([]);
      outbox.stop();
    });

    it('sends a typed note kept before spoken ones existed exactly as it always has, transcribing nothing', async () => {
      const server = aServer();
      const sent: unknown[] = [];
      const answering = server.sender.capture;
      server.sender.capture = (payload, signal) => {
        sent.push(payload);
        return answering(payload, signal);
      };
      const store = browserOutboxStore();
      await store.put({
        v: 1,
        id: 'item-typed',
        owner: 'user-ada',
        commandId: 'command-typed',
        capturedAt: '2026-10-01T08:00:00.000Z',
        workspaceId: 'ws-work',
        decided: true,
        message: 'Ring the plumber',
        typeId: 'type-task',
        files: [],
        landed: false,
        refused: null,
      });

      const outbox = aTab(server, { store });
      await outbox.send();
      await settled();

      expect(sent).toEqual([
        {
          commandId: 'command-typed',
          issuedAt: '2026-10-01T08:00:00.000Z',
          workspaceId: 'ws-work',
          itemId: 'item-typed',
          message: 'Ring the plumber',
          typeId: 'type-task',
        },
      ]);
      expect(server.transcribeCalls).toBe(0);
      expect(await store.all()).toEqual([]);
    });

    it('treats a recording the Worker refuses as empty as one in which nothing was heard, so putting it back keeps no recording', async () => {
      const server = aServer();
      server.transcriptionRefused = new CommandRefused(400, 'The recording could not be transcribed (400).');
      const outbox = aTab(server);

      expect(await outbox.addRecorded(spoken('anything'))).toBe('nothing');
      await settled();

      expect(server.captureCalls).toBe(0);
      const [entry] = outbox.getShown();
      expect(stateOf(entry!)).toEqual({ waiting: false, notSent: NOTHING_HEARD });
      expect(whatGoesBack(entry!).recording).toBeNull();
    });

    it('is not sent with no words, and says nothing was heard, where the recording held none', async () => {
      const server = aServer();
      const outbox = aTab(server);

      expect(await outbox.addRecorded(spoken('   '))).toBe('nothing');
      await settled();

      expect(server.captureCalls).toBe(0);
      expect(outbox.getShown().map(stateOf)).toEqual([{ waiting: false, notSent: NOTHING_HEARD }]);
    });

    it('lets the captures behind it go while the transcriber turns it away for now', async () => {
      const server = aServer();
      server.transcriptionRefused = new CommandRefused(429, 'transcribing failed: 429');
      const outbox = aTab(server);
      await outbox.addRecorded(spoken('Ring the plumber'));
      await outbox.add(capture('Pay the gas bill'));
      await settled();

      expect(messages(server)).toEqual(['Pay the gas bill']);
      expect(outbox.getShown().map((entry) => needsWords(entry))).toEqual([true]);
      outbox.stop();
    });

    it('sends no other recording in the pass once the transcriber has turned one away for now', async () => {
      const server = aServer();
      server.reachable = false;
      const outbox = aTab(server);
      await outbox.addRecorded(spoken('Ring the plumber'));
      await outbox.addRecorded(spoken('Pay the gas bill'));
      Object.assign(server, {
        reachable: true,
        transcribeCalls: 0,
        transcriptionRefused: new CommandRefused(429, 'transcribing failed: 429'),
      });

      await outbox.send();
      await settled();

      expect(server.transcribeCalls).toBe(1);
      expect(outbox.getShown().map((entry) => needsWords(entry))).toEqual([true, true]);
      outbox.stop();
    });
  });

  describe('a spoken note is transcribed in the language it was recorded under, whenever it is sent', () => {
    it.each([
      { situation: 'recorded under Dutch', language: 'nl' as const },
      { situation: 'recorded under English', language: 'en' as const },
      { situation: 'recorded under none, or written before a language could be named', language: undefined },
    ])('$situation', async ({ language }) => {
      const server = aServer();
      server.reachable = false;
      const outbox = aTab(server);
      await outbox.addRecorded({ ...spoken('Ring the plumber'), language });
      await settled();
      const [waiting] = outbox.getShown();
      expect(waiting?.recording?.language).toBe(language);
      // Nothing named is no field at all, as on an entry from before.
      if (!language) expect(waiting?.recording).not.toHaveProperty('language');

      // The first try, with no connection, was made in it too.
      expect(server.transcribedIn).toEqual([language]);
      server.transcribedIn.length = 0;
      server.reachable = true;
      await outbox.send();
      await settled();

      expect(server.transcribedIn).toEqual([language]);
      outbox.stop();
    });
  });

  describe('a spoken note is one Item however often, and from however many tabs, it is sent', () => {
    it.each([
      { situation: 'two tabs send it at once', losesAnswer: false },
      { situation: 'the answer to its capture is lost, and it is sent again', losesAnswer: true },
    ])('$situation', async ({ losesAnswer }) => {
      const server = aServer();
      server.reachable = false;
      const acrossTabs: Lock = inTabLock();
      const first = aTab(server, { lock: acrossTabs });
      const second = aTab(server, { lock: acrossTabs });
      const note = spoken('Ring the plumber');
      await first.addRecorded(note);

      server.reachable = true;
      server.losesNextAnswer = losesAnswer;
      await Promise.all([first.send(), second.send()]);
      await first.send();
      await settled();

      expect([...server.items.values()].map(({ itemId, message }) => [itemId, message])).toEqual([
        [note.id, 'Ring the plumber'],
      ]);
      expect(server.transcribed).toBe(1);
      expect(first.getShown()).toEqual([]);
      first.stop();
      second.stop();
    });
  });

  describe('a spoken note the page closed on is finished by the next page, as one Item', () => {
    /** Storage that fails on its `dies`th write or delete of the note, as a frozen tab does between two steps. */
    const dyingAt = (dies: number): OutboxStore => {
      const real = browserOutboxStore();
      let writes = 0;
      return {
        all: () => real.all(),
        put: async (entry) => {
          if ((writes += 1) === dies) throw new Error('the tab was frozen');
          return real.put(entry);
        },
        remove: async (id) => {
          if ((writes += 1) === dies) throw new Error('the tab was frozen');
          return real.remove(id);
        },
      };
    };

    it.each([
      {
        situation: 'after it was kept, before it was sent to be transcribed',
        firstTab: (server: Server) => aTab(server),
        offline: true,
      },
      {
        situation: 'while waiting on the transcriber',
        firstTab: (server: Server) => aTab(server, { sender: { ...server.sender, transcribe: () => new Promise(() => {}) } }),
        offline: false,
      },
      { situation: 'before its words were kept', firstTab: (server: Server) => aTab(server, { store: dyingAt(2) }), offline: false },
      {
        situation: 'between its words and the capture being answered',
        firstTab: (server: Server) => aTab(server, { store: dyingAt(3) }),
        offline: false,
      },
      {
        situation: 'before the finished capture was forgotten',
        firstTab: (server: Server) => aTab(server, { store: dyingAt(4) }),
        offline: false,
      },
    ])('$situation', async ({ firstTab, offline }) => {
      const server = aServer();
      server.online = !offline;
      const first = firstTab(server);
      void first.addRecorded(spoken('Ring the plumber'));
      await settled();
      first.stop();

      server.online = true;
      const next = aTab(server, { owner: null });
      next.signedInAs('user-ada');
      await next.send();
      await settled();

      expect(messages(server)).toEqual(['Ring the plumber']);
      expect(next.getShown()).toEqual([]);
      expect(await browserOutboxStore().all()).toEqual([]);
      next.stop();
    });
  });

  describe('a copy of Cockpit about to be frozen does not hold up sending, and one merely hidden keeps sending', () => {
    const tab = (event: 'hidden' | 'visible' | 'freeze' | 'pagehide' | 'resume' | 'pageshow') => {
      if (event === 'hidden' || event === 'visible') {
        Object.defineProperty(document, 'visibilityState', { value: event, configurable: true });
        document.dispatchEvent(new Event('visibilitychange'));
      } else if (event === 'pagehide' || event === 'pageshow') window.dispatchEvent(new Event(event));
      else document.dispatchEvent(new Event(event));
    };
    afterEach(() => {
      // Unmounted first, so putting the page back kicks no outbox into the next case.
      cleanup();
      tab('visible');
    });

    /** A lock that says whether its turn is held, as another tab would find out by waiting. */
    function aLockWatched() {
      const inner = inTabLock();
      const watched = { held: false, lock: null as unknown as Lock };
      watched.lock = <T,>(work: () => Promise<T>) =>
        inner(async () => {
          watched.held = true;
          try {
            return await work();
          } finally {
            watched.held = false;
          }
        });
      return watched;
    }

    it.each([
      { situation: 'the page is about to be frozen', going: () => tab('freeze') },
      { situation: 'the page is leaving', going: () => tab('pagehide') },
    ])('stops a send in progress when $situation, lets go of its turn, and keeps the capture waiting, never refused', async ({ going }) => {
      const server = aServer();
      // A send that never answers and ignores being aborted: only the outbox itself can end it.
      let hangs = true;
      const sender: Sender = {
        ...server.sender,
        capture: (payload, signal) => (hangs ? new Promise(() => {}) : server.sender.capture(payload, signal)),
      };
      const watched = aLockWatched();
      const outbox = aTab(server, { lock: watched.lock, sender, frozen: pageIsFrozen });
      anOpenApp(outbox);
      await outbox.add(capture('Ring the plumber'));
      await settled();
      expect(watched.held).toBe(true);

      await act(async () => {
        going();
        await settled();
      });

      expect(watched.held).toBe(false);
      expect(stateOf(outbox.getShown()[0]!)).toEqual({ waiting: true });
      expect(messages(server)).toEqual([]);

      hangs = false;
      await act(async () => {
        tab('resume');
        await settled();
      });
      expect(messages(server)).toEqual(['Ring the plumber']);
      outbox.stop();
    });

    it.each([
      { situation: 'the page resumes', back: () => tab('resume') },
      { situation: 'the page is shown again', back: () => tab('pageshow') },
      { situation: 'the page becomes visible', back: () => tab('visible') },
    ])('sends what waited when $situation', async ({ back }) => {
      const server = aServer();
      const outbox = aTab(server, { frozen: pageIsFrozen });
      anOpenApp(outbox);
      tab('freeze');
      await outbox.add(capture('Ring the plumber'));
      await settled();
      expect(messages(server)).toEqual([]);

      await act(async () => {
        back();
        await settled();
      });

      expect(messages(server)).toEqual(['Ring the plumber']);
      outbox.stop();
    });

    it('withdraws its wait for the turn to send when the page is about to be frozen, and the capture stays waiting', async () => {
      const server = aServer();
      // Another tab holds the turn: this one's request queues behind it.
      const signals: (AbortSignal | undefined)[] = [];
      const queued: Lock = (work, signal) => {
        signals.push(signal);
        return new Promise((_, reject) => signal?.addEventListener('abort', () => reject(new DOMException('aborted', 'AbortError'))));
      };
      const outbox = aTab(server, { lock: queued, frozen: pageIsFrozen });
      anOpenApp(outbox);
      await outbox.add(capture('Ring the plumber'));
      await settled();
      expect(signals[0]?.aborted).toBe(false);

      await act(async () => {
        tab('freeze');
        await settled();
      });

      expect(signals[0]?.aborted).toBe(true);
      expect(stateOf(outbox.getShown()[0]!)).toEqual({ waiting: true });
      outbox.stop();
    });

    it('sends at once on resuming while the pass the freeze cut short is still ending', async () => {
      const server = aServer();
      let hangs = true;
      const sender: Sender = {
        ...server.sender,
        capture: (payload, signal) => (hangs ? new Promise(() => {}) : server.sender.capture(payload, signal)),
      };
      const outbox = aTab(server, { sender, frozen: pageIsFrozen });
      anOpenApp(outbox);
      await outbox.add(capture('Ring the plumber'));
      await settled();

      await act(async () => {
        tab('freeze');
        hangs = false;
        tab('resume');
        await settled();
      });

      expect(messages(server)).toEqual(['Ring the plumber']);
      outbox.stop();
    });

    it('does not lengthen the wait to the next try because a freeze cut a send short', async () => {
      vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
      const server = aServer();
      const sender: Sender = { ...server.sender, capture: () => new Promise(() => {}) };
      const outbox = aTab(server, { sender, frozen: pageIsFrozen });
      anOpenApp(outbox);
      await outbox.add(capture('Ring the plumber'));
      await settled();
      await act(async () => {
        tab('freeze');
        await settled();
      });
      server.reachable = false;
      sender.capture = server.sender.capture;
      await act(async () => {
        tab('resume');
        await settled();
      });
      const attempted = server.captureCalls;

      // The first wait, as if nothing had been cut short.
      await vi.advanceTimersByTimeAsync(30_000);
      await settled();

      expect(server.captureCalls).toBe(attempted + 1);
      outbox.stop();
    });

    it('keeps sending while the page is only hidden', async () => {
      const server = aServer();
      const outbox = aTab(server, { frozen: pageIsFrozen });
      anOpenApp(outbox);
      await act(async () => tab('hidden'));

      await outbox.add(capture('Ring the plumber'));
      await settled();

      expect(messages(server)).toEqual(['Ring the plumber']);
      outbox.stop();
    });

    it.each([
      {
        situation: 'was already counting down when the page was frozen',
        arrange: async (outbox: CaptureOutbox) => {
          await outbox.add(capture('Ring the plumber'));
          await settled();
          tab('freeze');
        },
      },
      {
        situation: 'would have been started by a capture kept while frozen',
        arrange: async (outbox: CaptureOutbox) => {
          tab('freeze');
          await outbox.add(capture('Ring the plumber'));
          await settled();
        },
      },
    ])('starts no send when the retry $situation', async ({ arrange }) => {
      vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
      const server = aServer();
      const outbox = aTab(server, { frozen: pageIsFrozen });
      anOpenApp(outbox);
      server.reachable = false;
      await arrange(outbox);
      const attempted = server.captureCalls;

      await vi.advanceTimersByTimeAsync(10 * 60_000);
      await settled();

      expect(server.captureCalls).toBe(attempted);
      outbox.stop();
    });

    it('sends what waited, oldest first, once running again', async () => {
      const server = aServer();
      const outbox = aTab(server, { frozen: pageIsFrozen });
      anOpenApp(outbox);
      tab('freeze');
      await outbox.add(capture('First'));
      await outbox.add(capture('Second'));
      await settled();
      expect(messages(server)).toEqual([]);

      await act(async () => {
        tab('resume');
        await settled();
      });

      expect(server.captureOrder).toEqual(['First', 'Second']);
      outbox.stop();
    });
  });
});

describe('Capture', () => {
  /** The Workspace as the server last sent it, which holds none of what is being captured. */
  const read = { workspace: { id: 'ws-work', tenantId: 'tenant' }, items: [], filings: [], panels: [] } as unknown as WorkspaceSnapshot;
  const inTheInbox = () => changes.drawnOver(read).items.map((item) => item.title);

  describe('the Inbox draws the captures the outbox holds, ahead of the server', () => {
    it('draws a capture made without a connection, still waiting to send', async () => {
      const server = aServer();
      server.online = false;
      const outbox = aTab(server);
      anOpenApp(outbox);

      await outbox.add(capture('Ring the plumber'));
      await act(settled);

      expect(inTheInbox()).toEqual(['Ring the plumber']);
      expect(stateOf(outbox.getShown()[0]!)).toEqual({ waiting: true });
      outbox.stop();
    });

    it('keeps drawing it once it has landed, whole, and the outbox has let it go', async () => {
      const server = aServer();
      const outbox = aTab(server);
      anOpenApp(outbox);

      await outbox.add(capture('Ring the plumber'));
      await act(settled);

      expect(outbox.getShown()).toEqual([]);
      expect(inTheInbox()).toEqual(['Ring the plumber']);
      changes.readLanded('ws-work', changes.readStarted());
      expect(inTheInbox()).toEqual([]);
      outbox.stop();
    });

    it.each([
      {
        situation: 'a capture the server refused, which goes back in the box',
        make: async (outbox: CaptureOutbox, server: Server) => {
          server.refuseCapture = { message: 'Ring the plumber', because: new CommandRefused(400, 'No.') };
          await outbox.add(capture('Ring the plumber'));
        },
      },
      {
        situation: 'a spoken note not yet heard, which has no words to draw',
        make: async (outbox: CaptureOutbox, server: Server) => {
          server.online = false;
          await outbox.addRecorded(spoken('Ring the plumber'));
        },
      },
      {
        situation: 'a note filed on Panels, which is not an Inbox row once it lands',
        make: async (outbox: CaptureOutbox, server: Server) => {
          server.online = false;
          await outbox.add({ ...capture('Ring the plumber'), panelIds: ['p-1'] });
        },
      },
    ])('draws nothing for $situation', async ({ make }) => {
      const server = aServer();
      const outbox = aTab(server);
      anOpenApp(outbox);

      await make(outbox, server);
      await act(settled);

      expect(outbox.getShown()).toHaveLength(1);
      expect(inTheInbox()).toEqual([]);
      outbox.stop();
    });

    it('stops drawing a capture taken back before it was sent', async () => {
      const server = aServer();
      server.online = false;
      const outbox = aTab(server);
      anOpenApp(outbox);
      await outbox.add(capture('Ring the plumber'));
      await act(settled);

      await act(async () => void (await outbox.takeBack(outbox.getShown()[0]!.id)));

      expect(inTheInbox()).toEqual([]);
      outbox.stop();
    });
  });

  describe('a note added to an Item is drawn on it at once, and makes no row of its own', () => {
    const holding = {
      ...read,
      items: [{ id: 'item-landed', title: 'Ring the plumber', workspaceId: 'ws-work', workspaceDecided: true }],
    } as unknown as WorkspaceSnapshot;

    it('draws it under the Item while it waits to send, with no row added to the Inbox', async () => {
      const server = aServer();
      server.online = false;
      const outbox = aTab(server);
      anOpenApp(outbox);

      await outbox.add(addition('item-landed', 'about the boiler'));
      await act(settled);

      const drawn = changes.drawnOver(holding);
      expect(drawn.items.map((item) => item.title)).toEqual(['Ring the plumber']);
      expect(drawn.additions?.map((one) => [one.itemId, one.message])).toEqual([['item-landed', 'about the boiler']]);
      outbox.stop();
    });

    it('stops drawing it once refused, as its note goes back in the box', async () => {
      const server = aServer();
      server.refuseAddition = new CommandRefused(404, 'gone');
      const outbox = aTab(server);
      anOpenApp(outbox);

      await outbox.add(addition('item-landed', 'about the boiler'));
      await act(settled);

      expect(changes.drawnOver(holding).additions ?? []).toEqual([]);
      outbox.stop();
    });
  });

  describe('a capture landed by another tab stays drawn in this one until this one reads', () => {
    it('is drawn here from when the other tab kept it until a read of this tab’s begun after it landed', async () => {
      const server = aServer();
      // This tab cannot reach the server, so it is the other tab that lands it.
      const here = aTab(server, { sender: { ...server.sender, capture: () => Promise.reject(new TypeError('Failed to fetch')) } });
      anOpenApp(here);
      const elsewhere = aTab(server, { announce: (news) => here.heard(news) });

      await elsewhere.add(capture('Ring the plumber'));
      await act(settled);

      expect(messages(server)).toEqual(['Ring the plumber']);
      expect(here.getShown()).toEqual([]);
      expect(inTheInbox()).toEqual(['Ring the plumber']);
      changes.readLanded('ws-work', changes.readStarted());
      expect(inTheInbox()).toEqual([]);
      here.stop();
      elsewhere.stop();
    });
  });
});
