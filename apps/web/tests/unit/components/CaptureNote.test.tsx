import 'fake-indexeddb/auto';
import { IDBFactory } from 'fake-indexeddb';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { MAX_ATTACHMENT_SIZE, type DictationLanguage } from '@cockpit/shared';
import { DICTATION_LANGUAGE_KEY } from '../../../src/dictationLanguage';
import { CommandRefused, sendCommand, uploadAttachment } from '../../../src/api/client';
import {
  CaptureNote,
  KEEP_BOUND_MS,
  notKeptInTime,
  NO_WORKSPACE,
  STILL_LISTED,
  pasteKeyFor,
} from '../../../src/components/CaptureNote';
import { keptPayload } from '../../../src/captureOutbox';
import { UndoWhatJustHappened } from '../../../src/undo';
import type { CaptureOpening } from '../../../src/captureOpener';
import { foldEveryParent, unfoldedNow } from '../../../src/unfoldedParents';
import { dueDateLabel } from '../../../src/dueDate';
import {
  CaptureOutbox,
  OutboxProvider,
  browserOutboxStore,
  inTabLock,
  serverSender,
  type Lock,
  type OutboxStore,
} from '../../../src/captureOutboxSender';
import {
  KeptRecordings,
  KeptRecordingsProvider,
  browserRecordingStore,
  type KeptRecording,
  type RecordingStore,
} from '../../../src/keptRecordings';
import { forgetEverything } from '../../../src/session/forget';
import { WorkingOffline, stand } from '../../../src/offline';
import { restoreSavedReads, saveRead } from '../../../src/persistence';
import { fetchEmails, sentEmailsAvailable } from '../../../src/api/sentEmails';
import { emailFromItem } from '../../../src/emailDraft';
import { aTab } from '../../../src/draftAsk';
import { DICTATION_BLOCKED, DICTATION_NO_MICROPHONE } from '../../../src/dictation';
import {
  DICTATION_COULD_NOT_TRANSCRIBE,
  DICTATION_KEPT_TO_RETRY,
  DICTATION_TOO_MANY,
  DICTATION_STOPPED_AT_THE_LIMIT,
  DICTATION_NOTHING_RECORDED,
  DICTATION_RECORDING_EMPTY,
  type StartRecording,
} from '../../../src/recording';
import { aRecorder, aTranscriber } from '../support/recording';
import { aWakeLock } from '../support/wakeLock';
import type { WakeLockApi } from '../../../src/wakeLock';
import { whatArrived, type Arrived } from '../../../src/shares';
import { aShare, aSharedPhoto } from '../support/shares';
import { deviceIsIn } from '../support/timeZone';
import { captureHoldsFiles, keepCaptureForReload, peekKeptCapture } from '../../../src/keptCapture';

vi.mock('../../../src/api/client', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../../../src/api/client')>()),
  sendCommand: vi.fn(() => Promise.resolve({ ok: true as const, applied: true })),
  uploadAttachment: vi.fn(() => Promise.resolve({ ok: true as const, applied: true })),
}));

/**
 * F1: the page is chips, a box and a list, and every rule here is what it sends
 * and what it then shows. Nothing needs a browser - that a note captured
 * without a workspace really does turn up in every workspace's Inbox is a
 * query, proved against a real store in
 * apps/api/tests/integration/http/panel-items.test.ts, and the walk from the
 * header to the Inbox is tests/e2e/workspace-capture.test.ts.
 *
 * The API client is what is replaced, and IndexedDB is a fake one, so what
 * capturing does is the real outbox sending through the real sender
 * (`captureOutboxSender.tsx`); "reloaded" is the form drawn again over the same
 * stored outbox. When the outbox goes, and what it does with each answer, is
 * tests/unit/captureOutboxSender.test.tsx. Where the outbox cannot be written,
 * capture sends directly through `useCapture`, which is why `useCommand` is
 * replaced as well.
 */
const held = vi.hoisted(() => ({
  mutate: vi.fn(),
  /** Opens an Item's form, which the shell answers by changing the address. */
  open: vi.fn(),
  /** Closes an Item's form if it is the one open, which Undo asks. */
  /** The workspaces the account holds, which another tab can delete one of. */
  workspaces: [] as unknown[],
  /** The snapshot each workspace answers with; one left out is a workspace never read, which fails as offline does. */
  snapshots: {} as Record<string, unknown>,
  /** Each Workspace snapshot read asked for, in order. */
  snapshotReads: [] as string[],
  /** What a capture is refused with, if it is. */
  refuses: null as Error | null,
  /**
   * Held rather than answered on the spot, for a test that needs the request
   * still in flight - `isPending` follows this, and `settle()` answers it
   * with whatever `refuses` says at the time.
   */
  pending: false,
  settle: () => {},
}));

vi.mock('../../../src/emailDraft', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../../../src/emailDraft')>()),
  emailFromItem: vi.fn(),
}));
vi.mock('../../../src/draftAsk', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../../../src/draftAsk')>()),
  aTab: vi.fn(),
}));

vi.mock('../../../src/api/sentEmails', () => ({
  fetchEmails: vi.fn(),
  /** Whether the Workspace has a mailbox to list sent mail from; none unless a case says so. */
  sentEmailsAvailable: vi.fn(() => Promise.resolve(false)),
}));

/** The account's most-used answer, as the server gives it when Capture opens (`thePage`'s `mostUsed`). */
const mostUsedAsked = vi.hoisted(() => ({ answer: () => Promise.resolve({ panels: [] as unknown[] }) as Promise<unknown> }));
vi.mock('../../../src/api/mostUsedPanels', () => ({
  mostUsedPanelsQuery: { queryKey: ['mostUsedPanels'], queryFn: () => mostUsedAsked.answer(), staleTime: 0, retry: false },
}));

vi.mock('../../../src/itemForm', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../../../src/itemForm')>()),
  useOpenItem: () => held.open,
}));

vi.mock('../../../src/api/queries', async (importOriginal) => ({
  /** What a refusal from the queue reads as: the real words, offline included. */
  whyNotDone: (await importOriginal<typeof import('../../../src/api/queries')>()).whyNotDone,
  useCommand: () => ({ mutate: held.mutate, isPending: held.pending }),
  /** What a Panel made from File on is sent with: the client, as the real one sends through it. */
  useSendCommand: () => (args: { name: string; payload: unknown }) => sendCommand(args.name as never, args.payload as never),
  refusalFrom: ({ error }: { error: unknown }) =>
    error instanceof CommandRefused ? error.message : error ? 'That did not reach the server. Try again.' : null,
  workspacesQuery: {
    queryKey: ['workspaces'],
    queryFn: () => Promise.resolve({ workspaces: held.workspaces }),
  },
  snapshotQuery: (workspaceId: string) => ({
    queryKey: ['snapshot', workspaceId],
    queryFn: () => {
      held.snapshotReads.push(workspaceId);
      return held.snapshots[workspaceId] ? Promise.resolve(held.snapshots[workspaceId]) : Promise.reject(new Error('offline'));
    },
  }),
}));


const WORK = { id: 'ws-work', tenantId: 'tenant', name: 'Work', color: '#6f62b5' };
const HOME = { id: 'ws-home', tenantId: 'tenant', name: 'Home', color: '#3f8f78' };

/** What File on can offer: Work has two Dashboards and a Filter that is never offered; Home has one Panel. */
const aPanelOf = (id: string, name: string, dashboardId: string, kind: 'items' | 'filter' = 'items') => ({
  id,
  name,
  dashboardId,
  kind,
});
const WORK_SNAPSHOT = {
  dashboards: [
    { id: 'd-today', name: 'Today' },
    { id: 'd-later', name: 'Later' },
  ],
  panels: [
    aPanelOf('p-falcon', 'Falcon', 'd-today'),
    aPanelOf('p-overdue', 'Overdue', 'd-today', 'filter'),
    aPanelOf('p-reading', 'Reading list', 'd-later'),
  ],
  items: [],
  filings: [],
  duplicates: [],
};
const HOME_SNAPSHOT = {
  dashboards: [{ id: 'd-house', name: 'House' }],
  panels: [aPanelOf('p-garden', 'Garden', 'd-house')],
  items: [],
  filings: [],
  duplicates: [],
};

/**
 * The page, with a workspace already remembered as
 * the one you came from - which is what a capture that names no workspace is
 * recorded against (`lastVisited.ts`).
 */
/**
 * Every outbox a case made. Each keeps a retry timer and the signed-in owner
 * alive after its case ends, and sends into whatever case is running by then:
 * a slower case, such as one waiting on the formatted editor, then saw an
 * earlier case's capture as its own.
 */
const everyOutbox: CaptureOutbox[] = [];
afterEach(() => {
  for (const outbox of everyOutbox.splice(0)) outbox.signedInAs(null);
});

async function thePage({
  cameFrom = 'ws-home',
  startsIn = null,
  startsOn = null,
  heldMutation = false,
  store = browserOutboxStore(),
  online = true,
  dictating,
  wakeLock,
  arrived,
  onPutOn,
  onCaptured,
  onKept,
  onOpenedItem,
  recordingStore = browserRecordingStore(),
  recordingLock = inTabLock(),
  waitingRecordings = [],
  signedInAs = 'user-michael',
  mostUsed = () => Promise.resolve({ panels: [] }),
  beforeDrawing,
  shownAs,
}: {
  /** What the server answers the most-used read with when Capture opens: none used, unless a case says. */
  mostUsed?: () => Promise<unknown>;
  /** Run against the page's client before it is drawn: what the open restores from this device, for one. */
  beforeDrawing?: ((client: QueryClient) => Promise<void>) | undefined;
  /** The desk window rather than the page. */
  shownAs?: 'page' | 'window';
  /** Where recordings not yet transcribed are kept: the fake IndexedDB, unless a case says storage is unavailable. */
  recordingStore?: RecordingStore;
  /** The lock every tab takes, shared by two pages drawn as two tabs. */
  recordingLock?: Lock;
  /** Recordings already kept on this device when the page opens. */
  waitingRecordings?: KeptRecording[];
  /** Who is signed in on the device. */
  signedInAs?: string;
  cameFrom?: string;
  /** The workspace Where starts on, or null for *Any workspace*. */
  startsIn?: string | null;
  /** The Panel a + on its header opened this for. */
  startsOn?: CaptureOpening | { panelId: string; name: string; workspaceId: string } | null;
  /**
   * True for a test that needs a capture still in flight - `busy` (and
   * `held.pending`) stays true until the test calls `held.settle()`, which
   * answers with whatever `held.refuses` says at that moment.
   */
  heldMutation?: boolean;
  /** Where the outbox is kept: the fake IndexedDB, unless a case says storage is unavailable. */
  store?: OutboxStore;
  /** Whether the outbox may try to send: false for working offline, so what is captured waits. */
  online?: boolean;
  /** What the browser records with and the Worker transcribes with; no recorder, as in a browser that cannot record. */
  dictating?: {
    record?: StartRecording | null;
    transcribe?: (recording: Blob, language?: DictationLanguage) => Promise<string>;
    transcriber?: boolean;
    limitSeconds?: number;
  };
  /** The browser's wake lock, or a fake; left out, the browser's own, which jsdom has none of. */
  wakeLock?: () => WakeLockApi | undefined;
  /** What the share sheet handed over, as the page claimed it. */
  arrived?: Arrived | null;
  onPutOn?: () => void;
  onCaptured?: () => void;
  onKept?: () => void;
  onOpenedItem?: () => void;
} = {}) {
  held.workspaces = [WORK, HOME];
  held.snapshots = { 'ws-work': WORK_SNAPSHOT, 'ws-home': HOME_SNAPSHOT };
  held.snapshotReads = [];
  held.refuses = null;
  held.pending = false;
  held.settle = () => {};
  localStorage.clear();
  localStorage.setItem('cockpit.last-visited.workspace', cameFrom);

  // The real mutation calls back: `onSuccess` is what lists what was captured,
  // and `onError` is what puts the note back and says why.
  held.mutate = vi.fn(
    (_args, options?: { onSuccess?: () => void; onError?: (e: Error) => void }) => {
      const answer = () => {
        held.pending = false;
        if (held.refuses) options?.onError?.(held.refuses);
        else options?.onSuccess?.();
      };
      if (heldMutation) {
        held.pending = true;
        held.settle = answer;
      } else {
        answer();
      }
    },
  );
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  mostUsedAsked.answer = mostUsed;
  await beforeDrawing?.(client);
  const outbox = new CaptureOutbox({
    store,
    sender: serverSender,
    lock: inTabLock(),
    online: () => online,
    timeoutMs: 500,
  });
  outbox.signedInAs('user-michael');
  everyOutbox.push(outbox);
  for (const one of waitingRecordings) await recordingStore.put(one);
  const kept = new KeptRecordings({ store: recordingStore, lock: recordingLock });
  kept.signedInAs(signedInAs);
  const page = render(
    <QueryClientProvider client={client}>
      <OutboxProvider value={outbox}>
        <KeptRecordingsProvider value={kept}>
          <UndoWhatJustHappened>
          <CaptureNote shownAs={shownAs} startsIn={startsIn} startsOn={startsOn} dictating={dictating} wakeLock={wakeLock} arrived={arrived} onPutOn={onPutOn} onCaptured={onCaptured} onKept={onKept} onOpenedItem={onOpenedItem} />
          </UndoWhatJustHappened>
        </KeptRecordingsProvider>
      </OutboxProvider>
    </QueryClientProvider>,
  );
  // Nothing to choose from until the workspaces arrive.
  await screen.findByRole('button', { name: 'Work' });
  return Object.assign(userEvent.setup(), { client, outbox, kept, unmount: page.unmount, container: page.container });
}

/** Storage that refuses everything: a private window, or a full disk. */
const UNAVAILABLE: OutboxStore = {
  all: () => Promise.reject(new Error('unavailable')),
  put: () => Promise.reject(new Error('unavailable')),
  remove: () => Promise.reject(new Error('unavailable')),
};

/** Recording storage that refuses everything, as `UNAVAILABLE` is for the outbox. */
const RECORDINGS_UNAVAILABLE: RecordingStore = {
  all: () => Promise.reject(new Error('unavailable')),
  has: () => Promise.reject(new Error('unavailable')),
  put: () => Promise.reject(new Error('unavailable')),
  remove: () => Promise.reject(new Error('unavailable')),
};

/** The page drawn again over what the last one kept: a reload. */
async function reloaded(page: { unmount: () => void }, options: Parameters<typeof thePage>[0] = {}) {
  page.unmount();
  return thePage(options);
}

const mic = () => screen.getByRole('button', { name: 'Dictate' });

const box = () => screen.getByLabelText('What is on your mind?');
const chip = (name: string) => screen.getByRole('button', { name });
/** Every capture sent, through the outbox or directly. */
const capturedCalls = () => [
  ...vi
    .mocked(sendCommand)
    .mock.calls.filter(([name]) => name === 'capture_item')
    .map(([name, payload]) => ({ name, payload: payload as Record<string, unknown> })),
  ...held.mutate.mock.calls.map(([args]) => args).filter((args) => args.name === 'capture_item'),
];
/** The first capture sent, once it has been. */
const captured = async () => {
  await waitFor(() => expect(capturedCalls().length).toBeGreaterThan(0));
  return capturedCalls()[0]!;
};
/** Lets the outbox finish whatever it started, so "nothing was sent" is an answer. */
const settled = async () => {
  await act(async () => {
    for (let i = 0; i < 100; i++) await new Promise((resolve) => setImmediate(resolve));
  });
};
const everythingAsked = () => [
  ...vi.mocked(sendCommand).mock.calls.map(([name]) => name),
  ...held.mutate.mock.calls.map(([args]) => args.name),
];
/** The line beside the Capture button, once something has been captured. */
const captureLine = () => screen.getByText(/^Captured “/);
const undoButton = () => screen.getByRole('button', { name: 'Undo' });

const aPhoto = () => new File(['bytes'], 'photo.png', { type: 'image/png' });
/** Matches that file by name, since two `File`s compare equal whatever they hold. */
const aPhotoFile = expect.objectContaining({ name: 'photo.png' });
function aFile(name: string, type: string, size?: number): File {
  const file = new File(['bytes'], name, { type });
  if (size !== undefined) Object.defineProperty(file, 'size', { value: size });
  return file;
}
const carrying = (...files: File[]) => ({ dataTransfer: { types: ['Files'], files } });

describe('Capture', () => {
  beforeEach(() => {
    // A browser of its own for every case: nothing kept by the last one.
    globalThis.indexedDB = new IDBFactory();
    held.open.mockClear();
    held.mutate.mockClear();
    vi.mocked(sendCommand).mockReset();
    vi.mocked(sendCommand).mockResolvedValue({ ok: true as const, applied: true });
    vi.mocked(uploadAttachment).mockReset();
    vi.mocked(uploadAttachment).mockResolvedValue({ ok: true as const, applied: true });
  });

  describe('the capture page writes down a note and where it goes', () => {
    it('captures against the workspace you came from, saying where it belongs is undecided', async () => {
      const user = await thePage();

      await user.type(box(), 'Ask Ada about the backup window');
      await user.click(chip('Capture'));

      expect((await captured()).payload.message).toBe('Ask Ada about the backup window');
      // The workspace it was captured from is still recorded: it is an honest
      // fact, and it is what the foreign key needs.
      expect((await captured()).payload.workspaceId).toBe('ws-home');
      expect((await captured()).payload.workspaceDecided).toBe(false);
    });

    it('asks no Type, and captures without one', async () => {
      const user = await thePage();

      expect(screen.queryByRole('group', { name: 'Type' })).toBeNull();
      await user.type(box(), 'Maybe the onboarding is two screens');
      await user.click(chip('Capture'));

      expect((await captured()).payload).not.toHaveProperty('typeId');
    });

    it('captures into a workspace once one is chosen, and says that is where it belongs', async () => {
      const user = await thePage();

      await user.click(chip('Work'));
      await user.type(box(), 'Book the venue deposit');
      await user.click(chip('Capture'));

      expect((await captured()).payload.workspaceId).toBe('ws-work');
      expect((await captured()).payload.workspaceDecided).toBeUndefined();
    });

    it('starts Where on the workspace it was opened in, and captures into it as decided', async () => {
      const user = await thePage({ startsIn: 'ws-work' });

      expect(chip('Work')).toHaveAttribute('aria-pressed', 'true');
      expect(chip('Any workspace')).toHaveAttribute('aria-pressed', 'false');
      await user.type(box(), 'Book the venue deposit');
      await user.click(chip('Capture'));

      expect((await captured()).payload.workspaceId).toBe('ws-work');
      expect((await captured()).payload.workspaceDecided).toBeUndefined();
    });

    it('holds a different workspace, once chosen, for every note captured after it', async () => {
      const user = await thePage({ startsIn: 'ws-work' });

      await user.click(chip('Home'));
      await user.type(box(), 'First for the customer');
      await user.click(chip('Capture'));
      await user.type(box(), 'Second for the customer');
      await user.click(chip('Capture'));

      await waitFor(() => expect(capturedCalls()).toHaveLength(2));
      expect(capturedCalls().map(({ payload }) => payload.workspaceId)).toEqual(['ws-home', 'ws-home']);
    });

    it('falls back to Any workspace when the one chosen is deleted in another tab', async () => {
      const user = await thePage();
      await user.click(chip('Work'));

      // Deleted elsewhere, and this page finds out the way every screen does -
      // the list it is drawn from comes back without it.
      held.workspaces = [HOME];
      await user.client.invalidateQueries({ queryKey: ['workspaces'] });
      await waitFor(() => expect(screen.queryByRole('button', { name: 'Work' })).toBeNull());

      // Which is what the row now says, rather than nothing being chosen.
      expect(chip('Any workspace')).toHaveAttribute('aria-pressed', 'true');
      await user.type(box(), 'Where does this go');
      await user.click(chip('Capture'));

      expect((await captured()).payload.workspaceId).toBe('ws-home');
      expect((await captured()).payload.workspaceDecided).toBe(false);
    });

    /**
     * The one *chosen* is the case above; this is the one it is captured
     * **from**, which nobody chose and which the page falls back for in the
     * same way (`workspaceToCaptureFrom`).
     *
     * Reachable while you sit on this page: deleting a workspace that is
     * neither the last nor the screen behind you leaves you here on purpose
     * (components/ManageWorkspaces.tsx), and the list comes back without it.
     * A page holding the deleted one would read a snapshot that is a 404 for
     * good, so the note would go in silence - which is what this whole change
     * exists to stop.
     */
    it('captures against a workspace that is still there when the one it came from is deleted', async () => {
      const user = await thePage({ cameFrom: 'ws-home' });

      held.workspaces = [WORK];
      await user.client.invalidateQueries({ queryKey: ['workspaces'] });
      await waitFor(() => expect(screen.queryByRole('button', { name: 'Home' })).toBeNull());

      await user.type(box(), 'Where does this go');
      await user.keyboard('{Control>}{Enter}{/Control}');

      expect((await captured()).payload.workspaceId).toBe('ws-work');
      expect((await captured()).payload.workspaceDecided).toBe(false);
    });

    it('captures nothing at all for an empty note', async () => {
      const user = await thePage();

      await user.click(chip('Capture'));

      await settled();
      expect(capturedCalls()).toEqual([]);
    });

    it('captures on the key under the hand, without reaching for the button', async () => {
      const user = await thePage();

      await user.type(box(), 'Two lines{Shift>}{Enter}{/Shift}and a second');
      await user.keyboard('{Control>}{Enter}{/Control}');

      expect((await captured()).payload.message).toBe('Two lines\nand a second');
    });
  });

  /**
   * "Keep a capture made offline, and send it once a connection gets
   * through" (issue 610). Capture never waits on the network: the box empties
   * once the note is kept on this device, and nothing the server or the
   * connection does afterwards puts it in danger.
   */
  describe('a capture is kept from the moment Capture is pressed until it lands, or until you confirm signing out', () => {
    it('empties the box once the note is kept', async () => {
      const user = await thePage();

      await user.type(box(), 'Ask Ada about the backup window');
      await user.click(chip('Capture'));

      await waitFor(() => expect(box()).toHaveValue(''));
    });

    it.each([
      { situation: 'captured with no connection', answer: () => Promise.reject(new TypeError('Failed to fetch')) },
      { situation: 'the send times out', answer: () => new Promise<never>(() => {}) },
      {
        situation: 'a server error',
        answer: () => Promise.reject(new CommandRefused(503, 'capture_item failed: 503')),
      },
    ])('empties the box and reads 1 waiting to send when $situation', async ({ answer }) => {
      vi.mocked(sendCommand).mockImplementation(answer);
      const user = await thePage();

      await user.type(box(), 'Ask Ada about the backup window');
      await user.click(chip('Capture'));

      await waitFor(() => expect(box()).toHaveValue(''));
      await waitFor(() => expect(screen.getByText('1 waiting to send')).toBeVisible());
      expect(screen.queryByRole('alert')).toBeNull();
    });

    it('is still waiting after the page is reloaded before it sends', async () => {
      vi.mocked(sendCommand).mockRejectedValue(new TypeError('Failed to fetch'));
      const user = await thePage();
      await user.type(box(), 'Ask Ada about the backup window');
      await user.click(chip('Capture'));
      await screen.findByText('1 waiting to send');

      await reloaded(user);

      expect(await screen.findByText('1 waiting to send', {}, { timeout: 2_000 })).toBeVisible();
      // The line and its Undo belong to the window that captured, not to the capture.
      expect(screen.queryByText(/^Captured “/)).toBeNull();
      expect(screen.queryByRole('button', { name: 'Undo' })).toBeNull();
    });

    /**
     * An expired sign-in sends you to the logon page, which empties the
     * browser of everything the last visit held (`session/forget.ts`) - and a
     * waiting capture is not the visit's, it is the person's.
     */
    it('is still waiting after the sign-in expired and the logon page emptied the browser', async () => {
      vi.mocked(sendCommand).mockRejectedValue(new CommandRefused(401, 'not signed in'));
      const user = await thePage();
      await user.type(box(), 'Ask Ada about the backup window');
      await user.click(chip('Capture'));
      await screen.findByText('1 waiting to send');

      await forgetEverything(user.client);
      await reloaded(user);

      expect(await screen.findByText('1 waiting to send', {}, { timeout: 2_000 })).toBeVisible();
    });

    it('takes a second capture at once while the first is still sending, and both wait', async () => {
      vi.mocked(sendCommand).mockImplementation(() => new Promise(() => {}));
      const user = await thePage();

      await user.type(box(), 'The first one');
      await user.click(chip('Capture'));
      await waitFor(() => expect(box()).toHaveValue(''));
      await user.type(box(), 'The second one');
      await user.click(chip('Capture'));

      await waitFor(() => expect(box()).toHaveValue(''));
      await waitFor(() => expect(screen.getByText('2 waiting to send')).toBeVisible());
    });

    it('keeps a second capture made while the first still waits, with no connection, and reads 2 waiting to send', async () => {
      const user = await thePage({ online: false });

      await user.type(box(), 'The first one');
      await user.click(chip('Capture'));
      await waitFor(() => expect(box()).toHaveValue(''));
      await user.type(box(), 'The second one');
      await user.click(chip('Capture'));

      await waitFor(() => expect(box()).toHaveValue(''));
      await waitFor(() => expect(screen.getByText('2 waiting to send')).toBeVisible());
      expect(sendCommand).not.toHaveBeenCalled();
    });

    it('keeps a capture made on a page opened again over a note already waiting, with no connection', async () => {
      const first = await thePage({ online: false });
      await first.type(box(), 'The first one');
      await first.click(chip('Capture'));
      await screen.findByText('1 waiting to send');

      const user = await reloaded(first, { online: false });
      await user.type(box(), 'The second one');
      await user.click(chip('Capture'));

      await waitFor(() => expect(box()).toHaveValue(''));
      expect(await screen.findByText('2 waiting to send', {}, { timeout: 2_000 })).toBeVisible();
    });

    /**
     * A write the browser's storage never answers used to leave every press
     * returning without a word.
     */
    describe('a note the outbox does not keep in time is said not to be, and stays in the box', () => {
      /** Storage whose writes hang until `release` lets them through. */
      function hangingStore() {
        const real = browserOutboxStore();
        const writes: { entry: Parameters<OutboxStore['put']>[0]; let: () => void }[] = [];
        return {
          writes,
          store: {
            ...real,
            put: (entry) =>
              new Promise<void>((resolve) => {
                writes.push({ entry, let: () => void real.put(entry).then(resolve) });
              }),
          } satisfies OutboxStore,
        };
      }
      const pressed = (note: string) => {
        fireEvent.change(box(), { target: { value: note } });
        fireEvent.submit(box().closest('form')!);
      };

      afterEach(() => vi.useRealTimers());

      it('says so once the write has outlasted the bound, with the note still in the box', async () => {
        const { store, writes } = hangingStore();
        const user = await thePage({ store });
        vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });

        pressed('The first one');
        await act(() => vi.advanceTimersByTimeAsync(KEEP_BOUND_MS - 1));
        expect(screen.queryByRole('alert')).toBeNull();
        await act(() => vi.advanceTimersByTimeAsync(1));

        expect(screen.getByRole('alert')).toHaveTextContent(notKeptInTime('store'));
        expect(box()).toHaveValue('The first one');
        expect(writes).toHaveLength(1);
      });

      it('answers a press made after that with another try, under the same entry, never a second note', async () => {
        const { store, writes } = hangingStore();
        const user = await thePage({ store });
        vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });

        pressed('The first one');
        await act(() => vi.advanceTimersByTimeAsync(KEEP_BOUND_MS));
        pressed('The first one');
        await act(() => vi.advanceTimersByTimeAsync(KEEP_BOUND_MS));

        expect(writes).toHaveLength(2);
        expect(writes[1]!.entry.id).toBe(writes[0]!.entry.id);
        expect(screen.getByRole('alert')).toHaveTextContent(notKeptInTime('store'));
        expect(box()).toHaveValue('The first one');
      });

      it('gives an Add to this a new entry of its own, never the hung capture\'s', async () => {
        const real = browserOutboxStore();
        const ids: string[] = [];
        let hangNext = false;
        const store: OutboxStore = {
          ...real,
          put: (entry) => {
            ids.push(entry.id);
            return hangNext ? new Promise<never>(() => {}) : real.put(entry);
          },
        };
        const user = await thePage({ store });
        await user.type(box(), 'First');
        await user.click(chip('Capture'));
        await screen.findByText(/^Captured “/);
        hangNext = true;
        vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
        pressed('X');
        await act(() => vi.advanceTimersByTimeAsync(KEEP_BOUND_MS));
        vi.useRealTimers();
        fireEvent.click(screen.getByRole('button', { name: /Add to this/ }));
        vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
        fireEvent.submit(box().closest('form')!);
        await act(() => vi.advanceTimersByTimeAsync(10));

        // The first capture, the capture of X that hung, and the addition: three entries (the first is written again as it lands).
        expect(new Set(ids).size).toBe(3);
      });

      it.each([
        { situation: 'the identical capture', change: () => {}, same: true },
        { situation: 'a different priority', change: () => fireEvent.click(screen.getByRole('button', { name: /^High/ })), same: false },
      ])('tries again under $situation as the same entry only when it is $same', async ({ change, same }) => {
        const { store, writes } = hangingStore();
        await thePage({ store });
        vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
        pressed('X');
        await act(() => vi.advanceTimersByTimeAsync(KEEP_BOUND_MS));

        change();
        pressed('X');
        await act(() => vi.advanceTimersByTimeAsync(10));

        expect(writes).toHaveLength(2);
        expect(writes[1]!.entry.id === writes[0]!.entry.id).toBe(same);
      });

      it('takes the note out of the box, and the line away, when the write does finish late', async () => {
        const { store, writes } = hangingStore();
        const user = await thePage({ store });
        vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });

        pressed('The first one');
        await act(() => vi.advanceTimersByTimeAsync(KEEP_BOUND_MS));
        vi.useRealTimers();
        writes[0]!.let();

        await waitFor(() => expect(box()).toHaveValue(''));
        expect(screen.queryByRole('alert')).toBeNull();
      });

      it('ignores a second press before the bound, so the one note is not kept twice', async () => {
        const { store, writes } = hangingStore();
        const user = await thePage({ store });
        vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });

        pressed('The first one');
        pressed('The first one');
        await act(() => vi.advanceTimersByTimeAsync(10));

        expect(writes).toHaveLength(1);
      });
    });

    /** Inferred: a private window, or storage refused, still captures - the old way. */
    it.each([
      { situation: 'the server takes it', refuses: null, box: '', alert: null },
      {
        situation: 'there is no connection',
        refuses: new TypeError('Failed to fetch'),
        box: 'Ask Ada about the backup window',
        alert: 'That did not reach the server. Try again.',
      },
    ])('sends directly where nothing can be kept on this device, and $situation', async ({ refuses, box: left, alert }) => {
      const user = await thePage({ store: UNAVAILABLE });
      held.refuses = refuses;

      await user.type(box(), 'Ask Ada about the backup window');
      await user.click(chip('Capture'));

      expect((await captured()).payload.message).toBe('Ask Ada about the backup window');
      await waitFor(() => expect(box()).toHaveValue(left));
      if (alert) expect(screen.getByRole('alert')).toHaveTextContent(alert);
      else expect(await screen.findByText(/^Captured “Ask Ada/)).toBeVisible();
    });
  });

  /**
   * The server refusing a capture is the one thing that stops it, and the
   * row says why rather than the note going quietly: its workspace deleted
   * elsewhere while it waited.
   */
  describe('a waiting capture the server refuses says why and can be put back', () => {
    it.each([
      { situation: 'its workspace was deleted meanwhile', because: 'workspace ws-work not found' },
    ])('reads 1 not sent with the reason when $situation, and Put back returns the note and its file', async ({ because }) => {
      vi.mocked(sendCommand).mockRejectedValue(new CommandRefused(404, because));
      const user = await thePage();
      await user.click(chip('Work'));
      fireEvent.drop(box(), carrying(aPhoto()));
      await screen.findByText('photo.png');
      await user.type(box(), 'Ask Ada about the backup window');
      await user.click(chip('Capture'));

      expect(await screen.findByText('1 not sent')).toBeVisible();
      expect(screen.getByText(because)).toBeVisible();
      expect(uploadAttachment).not.toHaveBeenCalled();
      // Chosen afresh before putting it back, so what comes back is visibly the capture's.
      await user.click(chip('Any workspace'));
      await user.click(screen.getByRole('button', { name: 'Put back' }));

      expect(box()).toHaveValue('Ask Ada about the backup window');
      expect(screen.getByText('photo.png')).toBeVisible();
      expect(chip('Work')).toHaveAttribute('aria-pressed', 'true');
      await waitFor(() => expect(screen.queryByText('1 not sent')).toBeNull());
      expect(user.outbox.getShown()).toEqual([]);
      // Back in the box already, so the line offers no second Undo of it.
      expect(screen.queryByRole('button', { name: 'Undo' })).toBeNull();
    });

    it('counts a note spoken in the Car view as waiting to send while its recording waits for its words', async () => {
      // The Worker cannot be reached, so its words stay to be had.
      vi.stubGlobal('fetch', () => Promise.reject(new TypeError('Failed to fetch')));
      const store = browserOutboxStore();
      await store.put({
        v: 2,
        id: '01900000-0000-7000-8000-000000000001',
        owner: 'user-michael',
        commandId: '01900000-0000-7000-8000-000000000002',
        capturedAt: new Date().toISOString(),
        workspaceId: 'ws-home',
        decided: false,
        message: '',
        files: [],
        recording: { type: 'audio/webm', bytes: new ArrayBuffer(5), seconds: 3, transcribed: false },
        landed: false,
        refused: null,
      });

      await thePage({ store });

      expect(await screen.findByText('1 waiting to send')).toBeVisible();
      vi.unstubAllGlobals();
    });

    it('puts back a spoken note refused before its words came back as its recording, kept with Retry', async () => {
      const store = browserOutboxStore();
      await store.put({
        v: 2,
        id: '01900000-0000-7000-8000-000000000001',
        owner: 'user-michael',
        commandId: '01900000-0000-7000-8000-000000000002',
        capturedAt: new Date().toISOString(),
        workspaceId: 'ws-home',
        decided: false,
        message: '',
        files: [],
        recording: { type: 'audio/webm', bytes: new ArrayBuffer(5), seconds: 3, transcribed: false },
        landed: false,
        refused: 'The recording could not be transcribed (415).',
      });
      const user = await thePage({ store });
      await user.type(box(), 'Half a thought');

      await user.click(await screen.findByRole('button', { name: 'Put back' }));

      expect(await screen.findByText('A recording of 0:03, not yet transcribed')).toBeVisible();
      expect(box()).toHaveValue('Half a thought');
      await waitFor(() => expect(user.outbox.getShown()).toEqual([]));
    });

    it('puts back a spoken note recorded under Dutch as a kept recording that is still Dutch', async () => {
      const store = browserOutboxStore();
      await store.put({
        v: 2,
        id: '01900000-0000-7000-8000-000000000001',
        owner: 'user-michael',
        commandId: '01900000-0000-7000-8000-000000000002',
        capturedAt: new Date().toISOString(),
        workspaceId: 'ws-home',
        decided: false,
        message: '',
        files: [],
        recording: { type: 'audio/webm', bytes: new ArrayBuffer(5), seconds: 3, transcribed: false, language: 'nl' },
        landed: false,
        refused: 'The recording could not be transcribed (415).',
      });
      const { dictating, transcriber } = dictate();
      const user = await thePage({ store, dictating });
      await user.click(await screen.findByRole('button', { name: 'Put back' }));

      await user.click(await screen.findByRole('button', { name: 'Retry' }));
      await transcriber.answers('words');

      expect(transcriber.languages()).toEqual(['nl']);
    });

    it('puts a note back once only, even where it cannot then be taken off the list', async () => {
      vi.mocked(sendCommand).mockRejectedValue(new CommandRefused(404, 'workspace ws-home not found'));
      const kept = browserOutboxStore();
      const user = await thePage({
        store: { ...kept, remove: () => Promise.reject(new Error('storage refused')) },
      });
      await user.type(box(), 'Ask Ada about the backup window');
      await user.click(chip('Capture'));
      const putBack = await screen.findByRole('button', { name: 'Put back' });

      await user.click(putBack);

      expect(box()).toHaveValue('Ask Ada about the backup window');
      expect(await screen.findByRole('alert')).toHaveTextContent(STILL_LISTED);
      // Still listed, and with nothing left to press that would put it back twice.
      expect(screen.getByText('1 not sent')).toBeVisible();
      expect(screen.queryByRole('button', { name: 'Put back' })).toBeNull();
    });
  });

  describe('with nothing to capture into, capture says so instead of capturing', () => {
    /**
     * The button is disabled through it, so the shortcut is the way in that
     * arrives - and it used to return having done nothing and said nothing,
     * which is "Find out why the capture-into-a-named-workspace walk fails
     * intermittently" (issue 219) itself. Said out loud rather than swallowed.
     *
     * With the last workspace gone there
     * is nowhere to capture *into*, and nothing is being read that could change
     * that - so "try that again" would be a promise nothing can keep. Reached
     * by deleting your last workspace elsewhere, since this client is only told
     * the list changed (`api/useServerEvents.ts`) and nothing sends it anywhere.
     */
    it('says there is nowhere to capture into once the last workspace is gone', async () => {
      const user = await thePage();

      held.workspaces = [];
      await user.client.invalidateQueries({ queryKey: ['workspaces'] });
      await waitFor(() => expect(screen.queryByRole('button', { name: 'Work' })).toBeNull());

      await user.type(box(), 'Book the venue deposit');
      await user.keyboard('{Control>}{Enter}{/Control}');

      await settled();
      expect(capturedCalls()).toEqual([]);
      expect(screen.getByRole('alert')).toHaveTextContent(NO_WORKSPACE);
      expect(box()).toHaveValue('Book the venue deposit');
    });
  });

  /**
   * "Undo a capture back into the box, in place of the Just captured list"
   * (issue 1104). The line and the draft Undo puts back are the form's own
   * memory; where the capture is when Undo is pressed is the outbox's, held
   * still here by the replaced API client.
   */
  describe('after Capture one line says what was captured and where, and Undo takes it back into the box', () => {
    const dismissals = () =>
      vi
        .mocked(sendCommand)
        .mock.calls.filter(([name]) => name === 'set_dismissed')
        .map(([, payload]) => payload as { itemId: string; dismissed: boolean });
    /** Opens File on and files the next note on this Panel of Work. */
    async function filingOn(user: Awaited<ReturnType<typeof thePage>>, panel: RegExp) {
      await user.click(chip('Work'));
      await user.click(screen.getByRole('textbox', { name: 'Find a Panel to file on' }));
      const list = await screen.findByRole('list', { name: 'Panels to file on' });
      await user.click(await within(list).findByRole('button', { name: panel }));
    }

    it('says nothing until something has been captured', async () => {
      await thePage();

      expect(screen.queryByText(/^Captured “/)).toBeNull();
      expect(screen.queryByRole('button', { name: 'Undo' })).toBeNull();
      expect(screen.queryByText('Just captured')).toBeNull();
    });

    it.each([
      { situation: 'the Inbox', panel: null, goesTo: 'Inbox' },
      { situation: 'a Panel, named', panel: /Falcon/, goesTo: 'Falcon' },
    ])('names $situation, with Undo, and empties the box', async ({ panel, goesTo }) => {
      const user = await thePage();
      if (panel) await filingOn(user, panel);

      await user.type(box(), 'Book the venue deposit');
      await user.click(chip('Capture'));

      await waitFor(() => expect(box()).toHaveValue(''));
      expect(captureLine()).toHaveTextContent(`Captured “Book the venue deposit” → ${goesTo}`);
      expect(undoButton()).toBeVisible();
    });

    it('names the second capture, and Undo takes back only it', async () => {
      const user = await thePage();
      await user.type(box(), 'The first one');
      await user.click(chip('Capture'));
      await waitFor(() => expect(box()).toHaveValue(''));
      await user.type(box(), 'The second one');
      await user.click(chip('Capture'));
      await waitFor(() => expect(captureLine()).toHaveTextContent('The second one'));
      await waitFor(() => expect(capturedCalls()).toHaveLength(2));

      await user.click(undoButton());

      await waitFor(() => expect(box()).toHaveValue('The second one'));
      const firstItem = capturedCalls().find((call) => call.payload.message === 'The first one')!.payload.itemId;
      expect(dismissals().map((one) => one.itemId)).not.toContain(firstItem);
      expect(screen.queryByText(/^Captured “/)).toBeNull();
    });

    it('has neither the line nor Undo once the window is opened again', async () => {
      const user = await thePage();
      await user.type(box(), 'Book the venue deposit');
      await user.click(chip('Capture'));
      await screen.findByRole('button', { name: 'Undo' });

      await reloaded(user);

      expect(screen.queryByText(/^Captured “/)).toBeNull();
      expect(screen.queryByRole('button', { name: 'Undo' })).toBeNull();
    });

    it('puts the note, priority, due date, files and Panels back in the box as captured', async () => {
      vi.useFakeTimers({ toFake: ['Date'], now: new Date(2026, 8, 30, 12) });
      try {
        const user = await thePage();
        await filingOn(user, /Falcon/);
        await user.click(chip('High priority'));
        await user.click(chip('Tmrw'));
        fireEvent.drop(box(), carrying(aPhoto()));
        await screen.findByText('photo.png');
        await user.type(box(), 'Send the invoice');
        await user.click(chip('Capture'));
        await waitFor(() => expect(box()).toHaveValue(''));
        expect(screen.queryByText('photo.png')).toBeNull();
        expect(screen.queryByRole('button', { name: 'Do not file on Falcon' })).toBeNull();

        await user.click(undoButton());

        await waitFor(() => expect(box()).toHaveValue('Send the invoice'));
        expect(chip('High priority')).toHaveAttribute('aria-pressed', 'true');
        expect(chip('Tmrw')).toHaveAttribute('aria-pressed', 'true');
        expect(screen.getByText('photo.png')).toBeVisible();
        expect(screen.getByRole('button', { name: 'Do not file on Falcon' })).toBeVisible();
        expect(chip('Work')).toHaveAttribute('aria-pressed', 'true');
      } finally {
        vi.useRealTimers();
      }
    });

    it('puts Where back on Any workspace for a capture left there', async () => {
      const user = await thePage();
      await user.type(box(), 'Where does this go');
      await user.click(chip('Capture'));
      await waitFor(() => expect(box()).toHaveValue(''));
      await user.click(chip('Work'));

      await user.click(undoButton());

      await waitFor(() => expect(box()).toHaveValue('Where does this go'));
      expect(chip('Any workspace')).toHaveAttribute('aria-pressed', 'true');
    });

    describe('takes the Item back wherever the capture is', () => {
      it('deletes an entry still unsent, so that nothing is sent', async () => {
        vi.mocked(sendCommand).mockRejectedValue(new TypeError('Failed to fetch'));
        const user = await thePage();
        await user.type(box(), 'Ask Ada about the backup window');
        await user.click(chip('Capture'));
        await screen.findByText('1 waiting to send');

        await user.click(undoButton());

        await waitFor(() => expect(box()).toHaveValue('Ask Ada about the backup window'));
        expect(user.outbox.getShown()).toEqual([]);
        expect(screen.queryByText('1 waiting to send')).toBeNull();
        expect(dismissals()).toEqual([]);
        vi.mocked(sendCommand).mockClear();
        await act(async () => {
          await user.outbox.send();
        });
        expect(everythingAsked()).toEqual([]);
      });

      it('waits for the answer to a capture being sent, then dismisses the Item', async () => {
        let answer: () => void = () => {};
        vi.mocked(sendCommand).mockImplementation((name) =>
          name === 'capture_item'
            ? new Promise((resolve) => {
                answer = () => resolve({ ok: true as const, applied: true });
              })
            : Promise.resolve({ ok: true as const, applied: true }),
        );
        const user = await thePage();
        await user.type(box(), 'Ask Ada about the backup window');
        await user.click(chip('Capture'));
        await captured();

        await user.click(undoButton());
        await settled();
        // Nothing is dismissed, nor is the box filled, before the answer comes.
        expect(dismissals()).toEqual([]);
        expect(box()).toHaveValue('');
        answer();

        await waitFor(() => expect(dismissals()).toHaveLength(1));
        expect(dismissals()[0]).toMatchObject({
          itemId: (await captured()).payload.itemId,
          dismissed: true,
        });
        await waitFor(() => expect(box()).toHaveValue('Ask Ada about the backup window'));
      });

      it('dismisses an Item that has landed', async () => {
        const user = await thePage();
        await user.type(box(), 'Ask Ada about the backup window');
        await user.click(chip('Capture'));
        const { payload } = await captured();
        await waitFor(() => expect(user.outbox.getShown()).toEqual([]));

        await user.click(undoButton());

        await waitFor(() => expect(dismissals()).toHaveLength(1));
        expect(dismissals()[0]).toMatchObject({ itemId: payload.itemId, dismissed: true });
        await waitFor(() => expect(box()).toHaveValue('Ask Ada about the backup window'));
      });

      it('dismisses once however often Undo is pressed', async () => {
        const user = await thePage();
        await user.type(box(), 'Ask Ada about the backup window');
        await user.click(chip('Capture'));
        await captured();
        await waitFor(() => expect(user.outbox.getShown()).toEqual([]));

        const undo = undoButton();
        await user.click(undo);
        fireEvent.click(undo);
        await settled();

        expect(dismissals()).toHaveLength(1);
        expect(box()).toHaveValue('Ask Ada about the backup window');
      });

      it('keeps the line and the box as they were where the Item cannot be dismissed, and can be pressed again', async () => {
        const user = await thePage();
        await user.type(box(), 'Ask Ada about the backup window');
        await user.click(chip('Capture'));
        await captured();
        await waitFor(() => expect(user.outbox.getShown()).toEqual([]));
        vi.mocked(sendCommand).mockRejectedValueOnce(new TypeError('Failed to fetch'));

        await user.click(undoButton());

        expect(await screen.findByRole('alert')).toHaveTextContent('That could not be undone. Try again.');
        expect(box()).toHaveValue('');
        await user.click(undoButton());
        await waitFor(() => expect(box()).toHaveValue('Ask Ada about the backup window'));
      });
    });
  });

  /**
   * "Open a captured Item's form from the Captured line" (issue 1639). Which
   * Workspace the form then draws from is tests/unit/components/ItemForm.test.tsx;
   * the walk from the line to the form is tests/e2e/capture.test.ts.
   */
  describe('the Captured line opens the Item once it is an Item, and the window it is in closes', () => {
    const lineButton = () => screen.queryByRole('button', { name: /^Captured “/ });
    const addToThis = () => screen.getByRole('button', { name: 'Add to this' });
    const itemCaptured = async () => (await captured()).payload.itemId;
    /** The Workspace's read answering with what has been captured, as it does once the tab has read after the landing. */
    const itemsAreRead = async (user: Awaited<ReturnType<typeof thePage>>) => {
      await waitFor(() => expect(capturedCalls().length).toBeGreaterThan(0));
      held.snapshots['ws-home'] = {
        ...HOME_SNAPSHOT,
        items: capturedCalls().map(({ payload }) => ({
          id: payload.itemId as string,
          title: 'A note',
          nextAction: null,
          completedAt: null,
          createdAt: new Date().toISOString(),
        })),
      } as never;
      await user.client.invalidateQueries({ queryKey: ['snapshot'] });
    };

    it('is a button that opens that Item once it has landed', async () => {
      const user = await thePage();
      await user.type(box(), 'Book the venue deposit');
      await user.click(chip('Capture'));
      await itemsAreRead(user);
      await waitFor(() => expect(lineButton()).not.toBeNull());

      await user.click(lineButton()!);

      expect(held.open).toHaveBeenCalledWith(await itemCaptured());
    });

    it('is text, with Undo still offered, while the note waits in the outbox, and a button once it lands', async () => {
      vi.mocked(sendCommand).mockRejectedValue(new TypeError('Failed to fetch'));
      const user = await thePage();
      await user.type(box(), 'Ask Ada about the backup window');
      await user.click(chip('Capture'));
      await screen.findByText('1 waiting to send');

      expect(captureLine()).toBeVisible();
      expect(lineButton()).toBeNull();
      expect(undoButton()).toBeVisible();
      await user.click(captureLine());
      expect(held.open).not.toHaveBeenCalled();

      vi.mocked(sendCommand).mockResolvedValue({ ok: true as const, applied: true });
      await act(async () => {
        await user.outbox.send();
      });
      await itemsAreRead(user);
      await waitFor(() => expect(lineButton()).not.toBeNull());
    });

    it('is text until the read that brings the Item has landed, though the note has left the outbox', async () => {
      const user = await thePage();
      await user.type(box(), 'Book the venue deposit');
      await user.click(chip('Capture'));
      await waitFor(() => expect(undoButton()).toBeVisible());
      await settled();

      expect(lineButton()).toBeNull();
      await itemsAreRead(user);
      await waitFor(() => expect(lineButton()).not.toBeNull());
    });

    it('names and opens the second capture', async () => {
      const user = await thePage();
      for (const note of ['The first one', 'The second one']) {
        await user.type(box(), note);
        await user.click(chip('Capture'));
        await waitFor(() => expect(box()).toHaveValue(''));
      }
      await waitFor(() => expect(capturedCalls()).toHaveLength(2));
      await itemsAreRead(user);
      await waitFor(() => expect(lineButton()).toHaveTextContent('The second one'));

      await user.click(lineButton()!);

      expect(held.open).toHaveBeenCalledWith(capturedCalls()[1]!.payload.itemId);
    });

    it('opens the same Item from the Added to line, which offers no Undo', async () => {
      const user = await thePage();
      await user.type(box(), 'Ring the plumber');
      await user.click(chip('Capture'));
      await itemsAreRead(user);
      await waitFor(() => expect(lineButton()).not.toBeNull());
      await user.click(addToThis());
      await user.type(box(), 'about the boiler');
      await user.click(chip('Add to this Item'));

      const line = await screen.findByRole('button', { name: 'Added to “Ring the plumber”' });
      await user.click(line);

      expect(held.open).toHaveBeenCalledWith(await itemCaptured());
      expect(screen.queryByRole('button', { name: 'Undo' })).toBeNull();
    });

    it('makes no request of its own when pressed', async () => {
      const user = await thePage();
      await user.type(box(), 'Book the venue deposit');
      await user.click(chip('Capture'));
      await itemsAreRead(user);
      await waitFor(() => expect(lineButton()).not.toBeNull());
      await settled();
      const asked = everythingAsked().length;

      await user.click(lineButton()!);
      await settled();

      expect(everythingAsked()).toHaveLength(asked);
    });

    it('tells the window to close once it has opened the Item', async () => {
      const onOpenedItem = vi.fn();
      const user = await thePage({ onOpenedItem });
      await user.type(box(), 'Book the venue deposit');
      await user.click(chip('Capture'));
      await itemsAreRead(user);
      await waitFor(() => expect(lineButton()).not.toBeNull());
      expect(onOpenedItem).not.toHaveBeenCalled();

      await user.click(lineButton()!);

      expect(held.open).toHaveBeenCalledWith(await itemCaptured());
      expect(onOpenedItem).toHaveBeenCalledTimes(1);
    });
  });

  /**
   * "Capture append: add to the Item you just captured with an Add to this
   * button" (issue 1640). The button lives on the Captured line, so it is the
   * form's own memory, as the line is; what the server does with an addition
   * is apps/api/tests/integration/http/item-additions.test.ts, and when the
   * outbox sends it is tests/unit/captureOutboxSender.test.tsx.
   */
  describe('Add to this is offered only on the Captured line, and the next capture goes on the Item it names', () => {
    const additionsSent = () =>
      vi
        .mocked(sendCommand)
        .mock.calls.filter(([name]) => name === 'append_to_item')
        .map(([, payload]) => payload as Record<string, unknown>);
    const addToThis = () => screen.getByRole('button', { name: 'Add to this' });
    /** Captures `note` and waits for the line naming it. */
    async function captureFirst(user: Awaited<ReturnType<typeof thePage>>, note: string) {
      await user.type(box(), note);
      await user.click(chip('Capture'));
      await waitFor(() => expect(captureLine()).toHaveTextContent(note));
    }

    it('is offered beside Undo once something is captured, and not before', async () => {
      const user = await thePage();
      expect(screen.queryByRole('button', { name: 'Add to this' })).toBeNull();

      await captureFirst(user, 'Ring the plumber');

      expect(undoButton()).toBeVisible();
    });

    it('sends the next note as an addition to that Item rather than a new one, and the line says so', async () => {
      const user = await thePage();
      await captureFirst(user, 'Ring the plumber');
      const itemId = (await captured()).payload.itemId;

      await user.click(addToThis());
      expect(chip('Add to this Item')).toBeVisible();
      await user.type(box(), 'about the boiler');
      await user.click(chip('Add to this Item'));

      await waitFor(() => expect(additionsSent()).toHaveLength(1));
      expect(additionsSent()[0]).toMatchObject({ itemId, message: 'about the boiler' });
      expect(capturedCalls()).toHaveLength(1);
      await waitFor(() => expect(box()).toHaveValue(''));
      expect(screen.getByText('Added to “Ring the plumber”')).toBeVisible();
      // One addition per press: Add to this again for the one after.
      expect(addToThis()).toBeVisible();
      expect(chip('Capture')).toBeVisible();
    });

    it('can be pressed again for the one after, onto the same Item', async () => {
      const user = await thePage();
      await captureFirst(user, 'Ring the plumber');
      const itemId = (await captured()).payload.itemId;
      for (const note of ['about the boiler', 'and the tap']) {
        await user.click(addToThis());
        await user.type(box(), note);
        await user.click(chip('Add to this Item'));
        await waitFor(() => expect(box()).toHaveValue(''));
      }

      await waitFor(() => expect(additionsSent()).toHaveLength(2));
      expect(additionsSent().map((one) => [one.itemId, one.message])).toEqual([
        [itemId, 'about the boiler'],
        [itemId, 'and the tap'],
      ]);
      expect(capturedCalls()).toHaveLength(1);
    });

    it('carries the priority picked in the strip for it, and puts its files on that Item', async () => {
      const user = await thePage();
      await captureFirst(user, 'Ring the plumber');
      const itemId = (await captured()).payload.itemId;

      await user.click(addToThis());
      await user.click(chip('High priority'));
      fireEvent.drop(box(), carrying(aPhoto()));
      await screen.findByText('photo.png');
      await user.type(box(), 'about the boiler');
      await user.click(chip('Add to this Item'));

      await waitFor(() => expect(additionsSent()).toHaveLength(1));
      expect(additionsSent()[0]).toMatchObject({ priority: 'high' });
      expect(additionsSent()[0]).not.toHaveProperty('dueDate');
      await waitFor(() => expect(uploadAttachment).toHaveBeenCalledWith(expect.objectContaining({ itemId, file: aPhotoFile })));
    });

    it('sends nothing for an empty note', async () => {
      const user = await thePage();
      await captureFirst(user, 'Ring the plumber');

      await user.click(addToThis());
      await user.click(chip('Add to this Item'));
      await settled();

      expect(additionsSent()).toEqual([]);
      expect(chip('Stop adding · new Item')).toBeVisible();
    });

    it('is gone once the window is opened again', async () => {
      const user = await thePage();
      await captureFirst(user, 'Ring the plumber');

      await reloaded(user);

      expect(screen.queryByRole('button', { name: 'Add to this' })).toBeNull();
    });

    it('counts an addition that cannot be sent yet as waiting to send', async () => {
      vi.mocked(sendCommand).mockImplementation((name) =>
        name === 'append_to_item' ? Promise.reject(new TypeError('Failed to fetch')) : Promise.resolve({ ok: true as const, applied: true }),
      );
      const user = await thePage();
      await captureFirst(user, 'Ring the plumber');

      await user.click(addToThis());
      await user.type(box(), 'about the boiler');
      await user.click(chip('Add to this Item'));

      expect(await screen.findByText('1 waiting to send')).toBeVisible();
    });

    it('shows one refused for good as not sent, and Put back fills the box with it', async () => {
      const because = 'The item this was added to is gone or dismissed, so it was not added.';
      vi.mocked(sendCommand).mockImplementation((name) =>
        name === 'append_to_item' ? Promise.reject(new CommandRefused(404, because)) : Promise.resolve({ ok: true as const, applied: true }),
      );
      const user = await thePage();
      await captureFirst(user, 'Ring the plumber');
      await user.click(addToThis());
      await user.type(box(), 'about the boiler');
      await user.click(chip('Add to this Item'));

      expect(await screen.findByText('1 not sent')).toBeVisible();
      expect(screen.getByText(because)).toBeVisible();
      await user.click(screen.getByRole('button', { name: 'Put back' }));

      expect(box()).toHaveValue('about the boiler');
      await waitFor(() => expect(screen.queryByText('1 not sent')).toBeNull());
      // The Item is gone, so the line no longer offers to add to it.
      expect(screen.queryByText('Added to “Ring the plumber”')).toBeNull();
      expect(screen.queryByRole('button', { name: 'Add to this' })).toBeNull();
    });

    it('keeps the line offering Add to this where only the addition’s file was refused and is put back', async () => {
      vi.mocked(uploadAttachment).mockRejectedValue(new CommandRefused(415, '"photo.png" is not a kind of file Cockpit accepts.'));
      const user = await thePage();
      await captureFirst(user, 'Ring the plumber');
      await user.click(addToThis());
      fireEvent.drop(box(), carrying(aPhoto()));
      await screen.findByText('photo.png');
      await user.type(box(), 'about the boiler');
      await user.click(chip('Add to this Item'));

      expect(await screen.findByText('1 not sent')).toBeVisible();
      await user.click(screen.getByRole('button', { name: 'Put back' }));

      await waitFor(() => expect(screen.queryByText('1 not sent')).toBeNull());
      expect(screen.getByText('Added to “Ring the plumber”')).toBeVisible();
      expect(addToThis()).toBeVisible();
    });

    it('says the app is offline where nothing can be kept on this device and the queue refuses it for that', async () => {
      const user = await thePage({ store: UNAVAILABLE });
      await captureFirst(user, 'Ring the plumber');
      // What the queue throws before sending while offline (`refuseWhileOffline`).
      vi.mocked(sendCommand).mockRejectedValueOnce(new WorkingOffline());

      await user.click(addToThis());
      await user.type(box(), 'about the boiler');
      await user.click(chip('Add to this Item'));

      expect(await screen.findByRole('alert')).toHaveTextContent("You're working offline");
      expect(box()).toHaveValue('about the boiler');
    });
  });

  /**
   * "Capture: Add to this lit shows what you are adding to" (issue 1799): the
   * panel is drawn from the form's own memory of the capture and the additions
   * kept from this window, so none of it is read from the server.
   */
  describe('while Add to this is lit, the box shows what the next note goes onto', () => {
    const panel = () => screen.queryByRole('group', { name: 'Adding to' });
    const addToThis = () => screen.getByRole('button', { name: 'Add to this' });
    async function captureFirst(user: Awaited<ReturnType<typeof thePage>>, note: string) {
      await user.type(box(), note);
      await user.click(chip('Capture'));
      await waitFor(() => expect(captureLine()).toHaveTextContent(note));
    }
    async function addOne(user: Awaited<ReturnType<typeof thePage>>, note: string) {
      await user.click(addToThis());
      await user.type(box(), note);
      await user.click(chip('Add to this Item'));
      await waitFor(() => expect(box()).toHaveValue(''));
      await waitFor(() => expect(chip('Capture')).toBeVisible());
    }

    describe('it lists the captured note and each addition made from this window, oldest first', () => {
      it('shows Adding to and the note alone for a note with no addition yet', async () => {
        const user = await thePage();
        await captureFirst(user, 'Call the plumber about the leak');
        expect(panel()).toBeNull();

        await user.click(addToThis());

        expect(panel()).toHaveTextContent('Adding to');
        expect(panel()).toHaveTextContent('Call the plumber about the leak');
        expect(within(panel()!).queryByText(/^Added /)).toBeNull();
      });

      it('lists one addition after the note, headed with its time', async () => {
        const user = await thePage();
        await captureFirst(user, 'Call the plumber about the leak');
        await addOne(user, 'He can come Tuesday after 3');

        await user.click(addToThis());

        expect(panel()!.textContent).toMatch(/Call the plumber about the leak.*Added \d{1,2}:\d{2}.*·.*He can come Tuesday after 3/s);
      });

      it('lists two additions oldest first', async () => {
        const user = await thePage();
        await captureFirst(user, 'Call the plumber about the leak');
        await addOne(user, 'first addition');
        await addOne(user, 'second addition');

        await user.click(addToThis());

        const text = panel()!.textContent!;
        expect(text.indexOf('Call the plumber')).toBeLessThan(text.indexOf('first addition'));
        expect(text.indexOf('first addition')).toBeLessThan(text.indexOf('second addition'));
      });

      it('lists an addition at once while it is still waiting to send', async () => {
        vi.mocked(sendCommand).mockImplementation((name) =>
          name === 'append_to_item' ? Promise.reject(new TypeError('Failed to fetch')) : Promise.resolve({ ok: true as const, applied: true }),
        );
        const user = await thePage();
        await captureFirst(user, 'Call the plumber about the leak');
        await addOne(user, 'waiting addition');
        expect(await screen.findByText('1 waiting to send')).toBeVisible();

        await user.click(addToThis());

        expect(panel()).toHaveTextContent('waiting addition');
      });

      it('lists only the new note after a new capture, with no earlier additions', async () => {
        const user = await thePage();
        await captureFirst(user, 'Call the plumber about the leak');
        await addOne(user, 'He can come Tuesday after 3');
        await user.type(box(), 'Order paper');
        await user.click(chip('Capture'));
        await waitFor(() => expect(captureLine()).toHaveTextContent('Order paper'));

        await user.click(addToThis());

        expect(panel()).toHaveTextContent('Order paper');
        expect(panel()).not.toHaveTextContent('Call the plumber');
        expect(panel()).not.toHaveTextContent('He can come Tuesday after 3');
      });

      it('is not drawn while Add to this is not lit', async () => {
        const user = await thePage();
        await captureFirst(user, 'Call the plumber about the leak');
        expect(panel()).toBeNull();

        await user.click(addToThis());
        await user.click(chip('Stop adding · new Item'));

        expect(panel()).toBeNull();
      });

      it('sends what is typed after a click on the panel to the box below, and leaves the panel as it was', async () => {
        const user = await thePage();
        await captureFirst(user, 'Call the plumber about the leak');
        await user.click(addToThis());

        await user.click(within(panel()!).getByText('Call the plumber about the leak'));
        await user.keyboard('typed after the click');

        expect(box()).toHaveValue('typed after the click');
        expect(panel()).toHaveTextContent('Call the plumber about the leak');
        expect(panel()).not.toHaveTextContent('typed after the click');
        expect(within(panel()!).queryByRole('textbox')).toBeNull();
      });
    });

    describe('it goes whenever adding ends, and Stop adding ends it with nothing sent', () => {
      it('goes once the addition is kept, and the line reads Added to', async () => {
        const user = await thePage();
        await captureFirst(user, 'Call the plumber about the leak');
        await user.click(addToThis());
        await user.type(box(), 'about the boiler');
        await user.click(chip('Add to this Item'));

        await waitFor(() => expect(panel()).toBeNull());
        expect(screen.getByText('Added to “Call the plumber about the leak”')).toBeVisible();
        expect(addToThis()).toBeVisible();
      });

      it('goes with Stop adding, offers Add to this again, and the next capture makes a new Item', async () => {
        const user = await thePage();
        await captureFirst(user, 'Call the plumber about the leak');
        await user.click(addToThis());

        await user.click(chip('Stop adding · new Item'));

        expect(panel()).toBeNull();
        expect(addToThis()).toBeVisible();
        await user.type(box(), 'A different thing');
        await user.click(chip('Capture'));
        await waitFor(() => expect(capturedCalls()).toHaveLength(2));
      });

      it('goes with the line when the Item is gone and the addition is put back', async () => {
        vi.mocked(sendCommand).mockImplementation((name) =>
          name === 'append_to_item'
            ? Promise.reject(new CommandRefused(404, 'The item this was added to is gone or dismissed, so it was not added.'))
            : Promise.resolve({ ok: true as const, applied: true }),
        );
        const user = await thePage();
        await captureFirst(user, 'Call the plumber about the leak');
        await user.click(addToThis());
        await user.type(box(), 'about the boiler');
        await user.click(chip('Add to this Item'));
        expect(await screen.findByText('1 not sent')).toBeVisible();
        await user.click(addToThis());
        expect(panel()).not.toBeNull();

        await user.click(screen.getByRole('button', { name: 'Put back' }));

        await waitFor(() => expect(panel()).toBeNull());
        expect(screen.queryByRole('button', { name: 'Add to this' })).toBeNull();
      });
    });
  });

  /**
   * "Capture: make Add to this readable and its way out plain" (issue 1983).
   * The button, the line and the panel are the form's own memory plus the copy
   * of the Workspace this tab already holds, so nothing here is read from the
   * server; the walk is tests/e2e/capture.test.ts.
   */
  describe('while adding, one button sends, one button stops, and the panel shows the Item as the tab holds it', () => {
    const panel = () => screen.queryByRole('group', { name: 'Adding to' });
    const addToThis = () => screen.getByRole('button', { name: 'Add to this' });
    const stopAdding = () => screen.queryByRole('button', { name: 'Stop adding · new Item' });
    const additionsSent = () => vi.mocked(sendCommand).mock.calls.filter(([name]) => name === 'append_to_item');
    async function captureFirst(user: Awaited<ReturnType<typeof thePage>>, note: string) {
      await user.type(box(), note);
      await user.click(chip('Capture'));
      await waitFor(() => expect(captureLine()).toHaveTextContent(note));
      await settled();
    }
    async function addOne(user: Awaited<ReturnType<typeof thePage>>, note: string) {
      await user.click(addToThis());
      await user.type(box(), note);
      await user.click(chip('Add to this Item'));
      await waitFor(() => expect(box()).toHaveValue(''));
    }
    /** The tab's copy of the Workspace holding the Item just captured, as the read after the landing leaves it. */
    const heldCopyHolds = (
      user: Awaited<ReturnType<typeof thePage>>,
      item: { title: string; description?: string | null },
      additions: { id: string; message: string; createdAt: string }[] = [],
    ) => {
      const itemId = capturedCalls()[0]!.payload.itemId as string;
      user.client.setQueryData(['snapshot', 'ws-home'], {
        ...HOME_SNAPSHOT,
        items: [{ id: itemId, nextAction: null, completedAt: null, createdAt: new Date().toISOString(), description: null, ...item }],
        additions: additions.map((one) => ({ ...one, tenantId: 't', itemId })),
      });
      return itemId;
    };
    const later = (minutes: number) => new Date(Date.now() + minutes * 60_000).toISOString();

    describe('R1: the line and the button', () => {
      it('reads Add to this Item and Adding to, with Stop adding, and offers neither Add to this nor Undo', async () => {
        const user = await thePage();
        await captureFirst(user, 'Book the car service');

        await user.click(addToThis());

        expect(chip('Add to this Item')).toBeVisible();
        expect(screen.queryByRole('button', { name: 'Capture' })).toBeNull();
        expect(screen.getByText('Adding to “Book the car service”')).toBeVisible();
        expect(stopAdding()).toBeVisible();
        expect(screen.queryByRole('button', { name: 'Add to this' })).toBeNull();
        expect(screen.queryByRole('button', { name: 'Undo' })).toBeNull();
      });

      it('reads Capture and Captured, with Undo and Add to this, until Add to this is pressed', async () => {
        const user = await thePage();
        await captureFirst(user, 'Book the car service');

        expect(chip('Capture')).toBeVisible();
        expect(captureLine()).toHaveTextContent('Captured “Book the car service”');
        expect(undoButton()).toBeVisible();
        expect(addToThis()).toBeVisible();
        expect(stopAdding()).toBeNull();
      });

      it('holds Show all in the panel corner and no ✕', async () => {
        const user = await thePage();
        await captureFirst(user, 'Book the car service');
        await user.click(addToThis());

        expect(within(panel()!).getByRole('button', { name: 'Show all' })).toBeVisible();
        expect(within(panel()!).queryByText('✕')).toBeNull();
        expect(screen.queryByRole('button', { name: 'Stop adding to this Item' })).toBeNull();
      });
    });

    describe('R2: adding ends with each addition and starts again in one press', () => {
      it('goes back to Capture, Added to and Add to this without Undo or the panel, once an addition is sent', async () => {
        const user = await thePage();
        await captureFirst(user, 'Book the car service');
        await addOne(user, 'Ask about the tyres');

        await waitFor(() => expect(panel()).toBeNull());
        expect(chip('Capture')).toBeVisible();
        expect(screen.getByText('Added to “Book the car service”')).toBeVisible();
        expect(addToThis()).toBeVisible();
        expect(screen.queryByRole('button', { name: 'Undo' })).toBeNull();
      });

      it('makes a new Item of the next note, which names it', async () => {
        const user = await thePage();
        await captureFirst(user, 'Book the car service');
        await addOne(user, 'Ask about the tyres');

        await user.type(box(), 'Order paper');
        await user.click(chip('Capture'));

        await waitFor(() => expect(capturedCalls()).toHaveLength(2));
        expect(captureLine()).toHaveTextContent('Captured “Order paper”');
      });

      it('lists the note and the addition when Add to this is pressed after an addition', async () => {
        const user = await thePage();
        await captureFirst(user, 'Book the car service');
        await addOne(user, 'Ask about the tyres');

        await user.click(addToThis());

        expect(panel()).toHaveTextContent('Book the car service');
        expect(panel()).toHaveTextContent('Ask about the tyres');
      });

      it('leaves the text in the box and sends nothing when Stop adding is pressed', async () => {
        const user = await thePage();
        await captureFirst(user, 'Book the car service');
        await user.click(addToThis());
        await user.type(box(), 'half a thought');

        await user.click(stopAdding()!);
        await settled();

        expect(box()).toHaveValue('half a thought');
        expect(chip('Capture')).toBeVisible();
        expect(panel()).toBeNull();
        expect(additionsSent()).toEqual([]);
        expect(capturedCalls()).toHaveLength(1);
      });

      it('sends an addition with Ctrl+Enter as the big button does', async () => {
        const user = await thePage();
        await captureFirst(user, 'Book the car service');
        await user.click(addToThis());
        await user.type(box(), 'Ask about the tyres{Control>}{Enter}{/Control}');

        await waitFor(() => expect(additionsSent()).toHaveLength(1));
        await waitFor(() => expect(screen.getByText('Added to “Book the car service”')).toBeVisible());
        expect(panel()).toBeNull();
      });
    });

    describe('R3: the panel shows the Item as the tab holds it', () => {
      it('shows the held title and description, a Captured heading, the note, then the additions oldest first', async () => {
        const user = await thePage();
        await captureFirst(user, 'car service');
        heldCopyHolds(user, { title: 'Book the car service', description: 'Garage on Elm Street' }, [
          { id: 'a2', message: 'second held', createdAt: later(2) },
          { id: 'a1', message: 'first held', createdAt: later(1) },
        ]);

        await user.click(addToThis());

        const text = panel()!.textContent!;
        const at = (what: string) => text.indexOf(what);
        expect(at('Book the car service')).toBeGreaterThan(-1);
        expect(at('Book the car service')).toBeLessThan(at('Garage on Elm Street'));
        expect(at('Garage on Elm Street')).toBeLessThan(at('Captured'));
        expect(at('Captured')).toBeLessThan(at('first held'));
        expect(at('first held')).toBeLessThan(at('second held'));
      });

      it('shows only the note, with no Captured heading, where the held title and description equal it', async () => {
        const user = await thePage();
        await captureFirst(user, 'Book the car service');
        heldCopyHolds(user, { title: 'Book the car service', description: 'Book the car service' });

        await user.click(addToThis());

        expect(panel()).toHaveTextContent('Book the car service');
        expect(within(panel()!).queryByText('Captured')).toBeNull();
      });

      it('shows the note and this window’s additions from its own memory where the tab holds no copy', async () => {
        const user = await thePage();
        await captureFirst(user, 'Book the car service');
        await addOne(user, 'kept here');

        await user.click(addToThis());

        expect(panel()).toHaveTextContent('Book the car service');
        expect(panel()).toHaveTextContent('kept here');
        expect(within(panel()!).queryByText('Captured')).toBeNull();
      });

      it('lists an addition kept here once where the held copy has it too', async () => {
        const user = await thePage();
        await captureFirst(user, 'Book the car service');
        await addOne(user, 'Ask about the tyres');
        await settled();
        await waitFor(() => expect(additionsSent()).toHaveLength(1));
        const sentId = (additionsSent()[0]![1] as { additionId: string }).additionId;
        heldCopyHolds(user, { title: 'Book the car service' }, [{ id: sentId, message: 'Ask about the tyres', createdAt: later(1) }]);

        await user.click(addToThis());

        expect(within(panel()!).getAllByText(/Ask about the tyres/)).toHaveLength(1);
      });

      it('lists an addition kept here whose words match a different one the held copy has', async () => {
        const user = await thePage();
        await captureFirst(user, 'Book the car service');
        await addOne(user, 'call back');
        await settled();
        heldCopyHolds(user, { title: 'Book the car service' }, [{ id: 'from-elsewhere', message: 'call back', createdAt: later(1) }]);

        await user.click(addToThis());

        expect(within(panel()!).getAllByText(/call back/)).toHaveLength(2);
      });

      it('lists an addition kept here that the held copy lacks after the ones it has', async () => {
        const user = await thePage();
        await captureFirst(user, 'Book the car service');
        await addOne(user, 'only here');
        await settled();
        heldCopyHolds(user, { title: 'Book the car service' }, [{ id: 'a1', message: 'from another window', createdAt: later(5) }]);

        await user.click(addToThis());

        const text = panel()!.textContent!;
        expect(text).toContain('only here');
        expect(text.indexOf('from another window')).toBeGreaterThan(-1);
        expect(text.indexOf('from another window')).toBeLessThan(text.indexOf('only here'));
      });
    });

    describe('R4: the panel never causes a Workspace read', () => {
      it('requests no read when Add to this is pressed over a held copy older than its freshness window', async () => {
        const user = await thePage();
        await captureFirst(user, 'Book the car service');
        heldCopyHolds(user, { title: 'Book the car service', description: 'Garage on Elm Street' });
        await settled();
        const reads = held.snapshotReads.length;

        await user.click(addToThis());
        await settled();

        expect(panel()).toHaveTextContent('Garage on Elm Street');
        expect(held.snapshotReads).toHaveLength(reads);
      });

      it('draws the panel while offline with nothing requested', async () => {
        const user = await thePage();
        await captureFirst(user, 'Book the car service');
        heldCopyHolds(user, { title: 'Book the car service', description: 'Garage on Elm Street' });
        await settled();
        held.snapshots = {};
        const reads = held.snapshotReads.length;
        const asked = everythingAsked().length;

        await user.click(addToThis());
        await settled();

        expect(panel()).toHaveTextContent('Garage on Elm Street');
        expect(held.snapshotReads).toHaveLength(reads);
        expect(everythingAsked()).toHaveLength(asked);
      });
    });

    describe('R5: the cap and Show all', () => {
      it('turns Show all into Show less and lifts the cap, and back', async () => {
        const user = await thePage();
        await captureFirst(user, 'Book the car service');
        await user.click(addToThis());
        expect(panel()!.className).toContain('max-h-[40vh]');

        await user.click(within(panel()!).getByRole('button', { name: 'Show all' }));

        expect(within(panel()!).getByRole('button', { name: 'Show less' })).toBeVisible();
        expect(panel()!.className).not.toContain('max-h-[40vh]');
        await user.click(within(panel()!).getByRole('button', { name: 'Show less' }));
        expect(panel()!.className).toContain('max-h-[40vh]');
      });

      it('opens capped again the next time, after Show all was pressed and adding ended', async () => {
        const user = await thePage();
        await captureFirst(user, 'Book the car service');
        await user.click(addToThis());
        await user.click(within(panel()!).getByRole('button', { name: 'Show all' }));
        await user.click(stopAdding()!);

        await user.click(addToThis());

        expect(within(panel()!).getByRole('button', { name: 'Show all' })).toBeVisible();
        expect(panel()!.className).toContain('max-h-[40vh]');
      });
    });
  });

  /**
   * "Warn at Capture when the note just captured repeats another" (issue 1115):
   * the pairs arrive in the snapshot, and Capture reads them for the Item it
   * just made. Detection is the server's job, so a pair is put in the snapshot
   * after the capture, as it arrives in life.
   */
  describe('a note that repeats another says so above the Captured line, while Undo is still offered', () => {
    const THREE_DAYS = 3 * 24 * 3_600_000;
    const anOther = (id: string, title: string) => ({
      id,
      title,
      nextAction: null,
      completedAt: null,
      createdAt: new Date(Date.now() - THREE_DAYS).toISOString(),
    });
    /** The snapshot the capture's Workspace answers with from now on, and the page told to read it again. */
    async function pairArrives(user: Awaited<ReturnType<typeof thePage>>, pairs: (id: string) => unknown[], items: unknown[] = []) {
      const id = (vi.mocked(sendCommand).mock.calls.find(([name]) => name === 'capture_item')![1] as { itemId: string }).itemId;
      held.snapshots['ws-home'] = {
        ...HOME_SNAPSHOT,
        items: [anOther('item-bob', 'Call Bob about the invoice'), anOther(id, 'Call Bob re the invoice'), ...items],
        filings: [],
        duplicates: pairs(id),
      };
      await user.client.invalidateQueries({ queryKey: ['snapshot'] });
    }
    const captureOne = async (user: Awaited<ReturnType<typeof thePage>>, note = 'Call Bob re the invoice') => {
      await user.type(box(), note);
      await user.click(chip('Capture'));
      await screen.findByRole('button', { name: 'Undo' });
    };

    it('names the other note and when, with Open it, above the Captured line', async () => {
      const onOpenedItem = vi.fn();
      const user = await thePage({ onOpenedItem });
      await captureOne(user);

      await pairArrives(user, (id) => [{ itemId: id, otherItemId: 'item-bob' }]);

      const warning = await screen.findByText(/^Looks like “Call Bob about the invoice” \(3 days ago\)/);
      expect(warning.compareDocumentPosition(captureLine()) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
      expect(undoButton()).toBeVisible();
      await user.click(screen.getByRole('button', { name: 'Open it' }));
      expect(held.open).toHaveBeenCalledWith('item-bob');
      expect(onOpenedItem).toHaveBeenCalledTimes(1);
    });

    it('says nothing of a pair that names an earlier capture', async () => {
      const user = await thePage();
      await captureOne(user);

      await pairArrives(user, () => [{ itemId: 'item-bob', otherItemId: 'item-earlier' }], [anOther('item-earlier', 'Earlier')]);
      await settled();

      expect(screen.queryByText(/^Looks like/)).toBeNull();
    });

    it('is gone once the next capture is made', async () => {
      const user = await thePage();
      await captureOne(user);
      await pairArrives(user, (id) => [{ itemId: id, otherItemId: 'item-bob' }]);
      await screen.findByText(/^Looks like/);

      await user.type(box(), 'Something else entirely');
      await user.click(chip('Capture'));

      await waitFor(() => expect(screen.getAllByText(/^Captured “/)).toHaveLength(1));
      await settled();
      expect(screen.queryByText(/^Looks like/)).toBeNull();
    });

    it('says nothing of a capture still waiting to send', async () => {
      vi.mocked(sendCommand).mockRejectedValue(new TypeError('Failed to fetch'));
      const user = await thePage();
      await captureOne(user);

      await pairArrives(user, (id) => [{ itemId: id, otherItemId: 'item-bob' }]);
      await settled();

      expect(screen.getByText('1 waiting to send')).toBeVisible();
      expect(screen.queryByText(/^Looks like/)).toBeNull();
    });
  });

  describe('captures waiting or refused show as one line, only while there is one', () => {
    it('shows no line with nothing waiting', async () => {
      await thePage();

      expect(screen.queryByText(/waiting to send/)).toBeNull();
      expect(screen.queryByText(/not sent/)).toBeNull();
    });

    it('lists only what is waiting or refused after a reload, the landed ones dropping off', async () => {
      vi.mocked(sendCommand).mockImplementation((_name, payload) =>
        (payload as { message: string }).message === 'Landed'
          ? Promise.resolve({ ok: true as const, applied: true })
          : (payload as { message: string }).message === 'Refused'
            ? Promise.reject(new CommandRefused(404, 'workspace ws-home not found'))
            : Promise.reject(new TypeError('Failed to fetch')),
      );
      const user = await thePage();
      for (const note of ['Landed', 'Refused', 'Waiting']) {
        await user.type(box(), note);
        await user.click(chip('Capture'));
        await waitFor(() => expect(box()).toHaveValue(''));
      }
      await waitFor(() => expect(screen.getByText('1 not sent')).toBeVisible());

      await reloaded(user);

      expect(await screen.findByText('1 waiting to send')).toBeVisible();
      expect(screen.getByText('1 not sent')).toBeVisible();
      expect(screen.getByText('workspace ws-home not found')).toBeVisible();
      expect(screen.queryByText('Landed')).toBeNull();
    });
  });

  /**
   * "Drop files and paste images while capturing a message", issue 557. There
   * is no Item yet to attach to, so a file dropped or pasted waits as a chip
   * in the box until Capture makes one; what actually lands in R2 is proved
   * through the real interface in apps/api/tests/integration/http/attachments.test.ts.
   */
  describe('a file dropped or pasted anywhere on the form queues as an attachment, never as text', () => {
    it.each([
      { situation: 'the message box', target: () => box() },
      { situation: 'empty space on the form', target: () => chip('Any workspace') },
    ])('queues one dropped on $situation, highlighting the form while it is dragged over', async ({ target }) => {
      await thePage();

      fireEvent.dragOver(target(), carrying(aPhoto()));
      expect(box().closest('form')).toHaveClass('ring-accent');
      fireEvent.drop(target(), carrying(aPhoto()));

      expect(box().closest('form')).not.toHaveClass('ring-accent');
      expect(await screen.findByText('photo.png')).toBeVisible();
      expect(uploadAttachment).not.toHaveBeenCalled();
    });

    it('queues several files dropped at once, all of them', async () => {
      await thePage();

      fireEvent.drop(box(), carrying(aPhoto(), aFile('doc.pdf', 'application/pdf')));

      expect(await screen.findByText('photo.png')).toBeVisible();
      expect(screen.getByText('doc.pdf')).toBeVisible();
    });

    it('queues a file pasted with the cursor in the message box, and writes nothing into it', async () => {
      const user = await thePage();
      await user.type(box(), 'Ask Ada');

      fireEvent.paste(box(), { clipboardData: { files: [aPhoto()], types: ['Files'], getData: () => '' } });

      expect(await screen.findByText('photo.png')).toBeVisible();
      expect(box()).toHaveValue('Ask Ada');
    });

    it('queues a file pasted with the cursor on no field', async () => {
      await thePage();

      fireEvent.paste(chip('Capture'), {
        clipboardData: { files: [aPhoto()], types: ['Files'], getData: () => '' },
      });

      expect(await screen.findByText('photo.png')).toBeVisible();
    });

    it('lets a queued chip be removed before Capture is pressed', async () => {
      const user = await thePage();
      fireEvent.drop(box(), carrying(aPhoto()));
      await screen.findByText('photo.png');

      await user.click(screen.getByRole('button', { name: 'Remove photo.png' }));

      expect(screen.queryByText('photo.png')).toBeNull();
    });
  });

  /**
   * Found after shipping: the form gave no sign that dropping or pasting a
   * file was possible at all. Mirrors the Item form's own Attachments box -
   * a "Drag a file here, or" hint and an Add button, both shown whether or
   * not anything is queued yet.
   */
  describe('an Add button and a drag hint say a file can be attached, before anyone has tried', () => {
    it('always shows the drag hint and the Add button, even with nothing queued', async () => {
      await thePage();

      expect(screen.getByText(/^or drop/)).toBeVisible();
      expect(screen.getByRole('button', { name: '+ Add' })).toBeVisible();
    });

    it('keeps the hint beside the chip once something is queued', async () => {
      await thePage();

      fireEvent.drop(box(), carrying(aPhoto()));

      expect(await screen.findByText('photo.png')).toBeVisible();
      expect(screen.getByText(/^or drop/)).toBeVisible();
    });

    it('queues a file chosen through the picker the same way a dropped one queues', async () => {
      const user = await thePage();

      await user.upload(screen.getByLabelText('Files to attach'), aPhoto());

      expect(await screen.findByText('photo.png')).toBeVisible();
      expect(uploadAttachment).not.toHaveBeenCalled();
    });

    it('queues several files chosen at once, all of them', async () => {
      const user = await thePage();

      await user.upload(screen.getByLabelText('Files to attach'), [
        aPhoto(),
        aFile('doc.pdf', 'application/pdf'),
      ]);

      expect(await screen.findByText('photo.png')).toBeVisible();
      expect(screen.getByText('doc.pdf')).toBeVisible();
    });

    it('queues a Markdown file the device reports no type for, as a chip', async () => {
      const user = await thePage();
      const notes = aFile('notes.md', '');

      await user.upload(screen.getByLabelText('Files to attach'), notes);

      expect(await screen.findByText('notes.md')).toBeVisible();
      expect(screen.queryByRole('alert')).toBeNull();
    });

    it('queues a plain text file dropped on the form', async () => {
      await thePage();

      fireEvent.drop(box(), carrying(aFile('log.txt', 'text/plain')));

      expect(await screen.findByText('log.txt')).toBeVisible();
    });

    it('refuses a disallowed file chosen through the picker, the same as a dropped one', async () => {
      const user = await thePage();

      await user.upload(screen.getByLabelText('Files to attach'), aFile('notes.zip', 'application/zip'));

      expect(screen.getByRole('alert')).toHaveTextContent('"notes.zip" is not a kind of file Cockpit accepts.');
      expect(screen.queryByText('notes.zip')).toBeNull();
    });

    // + Photo is drawn for the narrow layout only by a class (`sm:hidden`), which no jsdom test can resolve; the phone and desk widths are the browser walk's.
    it('offers + Photo beside + Add, asking for images only where + Add asks for any file', async () => {
      await thePage();

      expect(screen.getByRole('button', { name: '+ Photo' })).toBeInTheDocument();
      expect(screen.getByRole('button', { name: '+ Add' })).toBeInTheDocument();
      expect(screen.getByLabelText('Photos to attach')).toHaveAttribute('accept', 'image/*');
      expect(screen.getByLabelText('Photos to attach')).toHaveAttribute('multiple');
      expect(screen.getByLabelText('Files to attach')).not.toHaveAttribute('accept');
    });

    it('queues two photos chosen at once with + Photo, as chips with previews, and uploads nothing yet', async () => {
      const user = await thePage();

      await user.upload(screen.getByLabelText('Photos to attach'), [
        aPhoto(),
        new File(['bytes'], 'second.jpg', { type: 'image/jpeg' }),
      ]);

      expect(await screen.findByText('photo.png')).toBeVisible();
      expect(screen.getByText('second.jpg')).toBeVisible();
      expect(uploadAttachment).not.toHaveBeenCalled();
    });

    it('refuses a HEIC photo chosen with + Photo by name, and queues nothing', async () => {
      const user = await thePage();

      await user.upload(screen.getByLabelText('Photos to attach'), aFile('IMG_0001.heic', 'image/heic'));

      expect(screen.getByRole('alert')).toHaveTextContent('"IMG_0001.heic" is not a kind of file Cockpit accepts.');
      expect(screen.queryByText('IMG_0001.heic')).toBeNull();
    });
  });

  describe('a queued file is checked against the allowlist and the 25MB cap before it queues', () => {
    it('refuses an oversized file by name, and does not queue it', async () => {
      await thePage();

      fireEvent.drop(box(), carrying(aFile('huge.png', 'image/png', MAX_ATTACHMENT_SIZE + 1)));

      expect(screen.getByRole('alert')).toHaveTextContent('"huge.png" is over the 25 MB limit.');
      expect(screen.queryByText('huge.png')).toBeNull();
    });

    it('refuses a disallowed type by name, and does not queue it', async () => {
      await thePage();

      fireEvent.drop(box(), carrying(aFile('notes.zip', 'application/zip')));

      expect(screen.getByRole('alert')).toHaveTextContent('"notes.zip" is not a kind of file Cockpit accepts.');
      expect(screen.queryByText('notes.zip')).toBeNull();
    });

    it('queues the valid files in a multi-file drop even where one is refused', async () => {
      await thePage();

      fireEvent.drop(box(), carrying(aFile('notes.zip', 'application/zip'), aPhoto()));

      expect(await screen.findByText('photo.png')).toBeVisible();
      expect(screen.getByRole('alert')).toHaveTextContent('"notes.zip" is not a kind of file Cockpit accepts.');
    });
  });

  describe('queued files upload to the item only once Capture has made it', () => {
    it('clears the chip queue once Capture is pressed, before any upload resolves', async () => {
      vi.mocked(uploadAttachment).mockImplementation(() => new Promise(() => {}));
      const user = await thePage();
      fireEvent.drop(box(), carrying(aPhoto()));
      await screen.findByText('photo.png');
      await user.type(box(), 'Ask Ada about the backup window');

      await user.click(chip('Capture'));

      await waitFor(() => expect(screen.queryByText('photo.png')).toBeNull());
    });

    it('sends each queued file as an attachment against the item Capture just made', async () => {
      const user = await thePage();
      fireEvent.drop(box(), carrying(aPhoto()));
      await screen.findByText('photo.png');
      await user.type(box(), 'Ask Ada about the backup window');

      await user.click(chip('Capture'));

      const { payload } = await captured();
      await waitFor(() =>
        expect(uploadAttachment).toHaveBeenCalledWith(
          expect.objectContaining({ itemId: payload.itemId, workspaceId: 'ws-home', file: aPhotoFile }),
        ),
      );
    });

    it('attaches each note’s files to its own item when a second is captured while the first is still uploading', async () => {
      let resolveFirst: (value: { ok: true; applied: true }) => void = () => {};
      vi.mocked(uploadAttachment).mockImplementationOnce(
        () => new Promise((resolve) => (resolveFirst = resolve)),
      );
      const user = await thePage();

      fireEvent.drop(box(), carrying(aPhoto()));
      await screen.findByText('photo.png');
      await user.type(box(), 'First note');
      await user.click(chip('Capture'));
      await waitFor(() => expect(uploadAttachment).toHaveBeenCalledTimes(1));

      fireEvent.drop(box(), carrying(aFile('second.pdf', 'application/pdf')));
      await screen.findByText('second.pdf');
      await user.type(box(), 'Second note');
      await user.click(chip('Capture'));
      // Made at once, though the first is still out.
      await waitFor(() => expect(box()).toHaveValue(''));

      await act(async () => resolveFirst({ ok: true, applied: true }));
      await waitFor(() =>
        expect(uploadAttachment).toHaveBeenNthCalledWith(
          2,
          expect.objectContaining({
            itemId: capturedCalls()[1]!.payload.itemId,
            file: expect.objectContaining({ name: 'second.pdf' }),
          }),
        ),
      );
    });
  });

  describe('a capture holding only files is kept and sent, and Undo puts the files back in an empty box', () => {
    const dismissals = () => vi.mocked(sendCommand).mock.calls.filter(([name]) => name === 'set_dismissed');

    it('sends no words, names the file, and uploads it to the Item', async () => {
      const user = await thePage();
      fireEvent.drop(box(), carrying(aPhoto()));
      await screen.findByText('photo.png');

      await user.click(chip('Capture'));

      const { payload } = await captured();
      expect(payload).toMatchObject({ message: '', files: [{ name: 'photo.png', type: 'image/png' }] });
      await waitFor(() => expect(uploadAttachment).toHaveBeenCalledWith(expect.objectContaining({ itemId: payload.itemId, file: aPhotoFile })));
      expect((payload.files as { id: string }[])[0]!.id).toBe(vi.mocked(uploadAttachment).mock.calls[0]![0].attachmentId);
    });

    it('says what was captured by the file’s name, and empties the box and the chip', async () => {
      const user = await thePage();
      fireEvent.drop(box(), carrying(aPhoto()));
      await screen.findByText('photo.png');

      await user.click(chip('Capture'));

      await waitFor(() => expect(captureLine()).toHaveTextContent('Captured “photo.png” → Inbox'));
      expect(screen.queryByText('photo.png')).toBeNull();
      expect(box()).toHaveValue('');
    });

    it('does nothing with no words and no files', async () => {
      const user = await thePage();

      await user.click(chip('Capture'));
      await settled();

      expect(everythingAsked()).toEqual([]);
      expect(screen.queryByText(/^Captured “/)).toBeNull();
    });

    it('does nothing with only blanks and no files', async () => {
      const user = await thePage();
      await user.type(box(), '   ');

      await user.click(chip('Capture'));
      await settled();

      expect(everythingAsked()).toEqual([]);
    });

    it('puts the file back in an empty box on Undo, and dismisses the Item', async () => {
      const user = await thePage();
      fireEvent.drop(box(), carrying(aPhoto()));
      await screen.findByText('photo.png');
      await user.click(chip('Capture'));
      await waitFor(() => expect(captureLine()).toBeVisible());
      await waitFor(() => expect(uploadAttachment).toHaveBeenCalled());
      const { payload } = await captured();

      await user.click(undoButton());

      await waitFor(() => expect(screen.getByText('photo.png')).toBeVisible());
      expect(box()).toHaveValue('');
      expect(dismissals().map(([, sent]) => (sent as { itemId: string }).itemId)).toEqual([payload.itemId]);
    });

    it('keeps it on the device with no connection, drawn by the file’s name, and sends nothing', async () => {
      const user = await thePage({ online: false });
      fireEvent.drop(box(), carrying(aPhoto()));
      await screen.findByText('photo.png');

      await user.click(chip('Capture'));

      expect(await screen.findByText('1 waiting to send')).toBeVisible();
      expect(user.outbox.getShown().map(keptPayload)).toMatchObject([{ message: '', files: [{ name: 'photo.png' }] }]);
      expect(sendCommand).not.toHaveBeenCalled();
    });

    it('keeps words and files together as it always did, naming the files too', async () => {
      const user = await thePage();
      fireEvent.drop(box(), carrying(aPhoto()));
      await screen.findByText('photo.png');
      await user.type(box(), 'Ask Ada about the backup window');

      await user.click(chip('Capture'));

      const { payload } = await captured();
      expect(payload).toMatchObject({ message: 'Ask Ada about the backup window', files: [{ name: 'photo.png' }] });
      // The file goes up after the capture answers. Wait for it here, or on a
      // loaded runner it lands in the next case's count of uploads.
      await waitFor(() => expect(uploadAttachment).toHaveBeenCalledTimes(1));
    });
  });

  describe('a refused file is named as not sent, without undoing the capture', () => {
    it('names every refused file, still attaches the others, and leaves the item captured', async () => {
      vi.mocked(uploadAttachment).mockImplementation((args) =>
        args.file.name === 'photo.png'
          ? Promise.resolve({ ok: true as const, applied: true })
          : Promise.reject(new CommandRefused(415, `"${args.file.name}" could not be attached.`)),
      );
      const user = await thePage();
      fireEvent.drop(
        box(),
        carrying(aPhoto(), aFile('one.pdf', 'application/pdf'), aFile('two.pdf', 'application/pdf')),
      );
      await screen.findByText('one.pdf');
      await user.type(box(), 'Ask Ada about the backup window');

      await user.click(chip('Capture'));

      await captured();
      await screen.findByText('1 not sent');
      const notSent = screen.getByText(/one\.pdf/);
      expect(notSent).toHaveTextContent('"one.pdf" could not be attached.');
      expect(notSent).toHaveTextContent('"two.pdf" could not be attached.');
      expect(uploadAttachment).toHaveBeenCalledTimes(3);
      expect(capturedCalls()).toHaveLength(1);
    });

    it('puts back only the refused file, the note having landed', async () => {
      vi.mocked(uploadAttachment).mockRejectedValue(new CommandRefused(415, '"doc.pdf" could not be attached.'));
      const user = await thePage();
      fireEvent.drop(box(), carrying(aFile('doc.pdf', 'application/pdf')));
      await screen.findByText('doc.pdf');
      await user.type(box(), 'Ask Ada about the backup window');
      await user.click(chip('Capture'));

      await user.click(await screen.findByRole('button', { name: 'Put back' }));

      expect(box()).toHaveValue('');
      expect(await screen.findByText('doc.pdf')).toBeVisible();
    });
  });

  /**
   * "Set a priority and a due date while capturing" (issue 611). The clock is
   * a Wednesday, the last day of September, so *Tmrw* crosses into October.
   */
  describe('one click sets a priority or a due date, and pressing the lit one again clears it', () => {
    beforeEach(() => {
      vi.useFakeTimers({ toFake: ['Date'], now: new Date(2026, 8, 30, 12) });
    });
    afterEach(() => {
      vi.useRealTimers();
    });

    const pressed = (name: string) => chip(name).getAttribute('aria-pressed') === 'true';
    const aDate = (day: string) =>
      fireEvent.change(screen.getByLabelText('Due date'), { target: { value: day } });
    const captureANote = async (user: Awaited<ReturnType<typeof thePage>>) => {
      await user.type(box(), 'Send the invoice');
      await user.click(chip('Capture'));
    };

    it('lights one priority at a time and captures it', async () => {
      const user = await thePage();

      await user.click(chip('High priority'));
      expect([pressed('Low priority'), pressed('Normal priority'), pressed('High priority')]).toEqual([
        false,
        false,
        true,
      ]);
      await user.click(chip('Low priority'));
      expect([pressed('Low priority'), pressed('High priority')]).toEqual([true, false]);
      await captureANote(user);

      expect((await captured()).payload.priority).toBe('low');
    });

    it('clears a priority pressed while lit, and captures none', async () => {
      const user = await thePage();

      await user.click(chip('High priority'));
      await user.click(chip('High priority'));

      expect(pressed('High priority')).toBe(false);
      await captureANote(user);
      expect((await captured()).payload).not.toHaveProperty('priority');
    });

    it('lights one due shortcut at a time, sending the day it names', async () => {
      const user = await thePage();

      await user.click(chip('Tmrw'));
      expect(pressed('Tmrw')).toBe(true);
      await user.click(chip('Today'));
      expect([pressed('Today'), pressed('Tmrw')]).toEqual([true, false]);
      await user.click(chip('Tmrw'));
      await captureANote(user);

      expect((await captured()).payload.dueDate).toBe('2026-10-01');
    });

    it('offers exactly Today, Tmrw and +7d, in that order', async () => {
      await thePage();

      const offered = within(screen.getByRole('group', { name: 'Due' }))
        .getAllByRole('button', { name: /^(Today|Tmrw|Fri|\+7d)$/ })
        .map((button) => button.textContent);

      expect(offered).toEqual(['Today', 'Tmrw', '+7d']);
    });

    it('clears a due shortcut pressed while lit, and captures no due date', async () => {
      const user = await thePage();

      await user.click(chip('Tmrw'));
      await user.click(chip('Tmrw'));

      expect(pressed('Tmrw')).toBe(false);
      await captureANote(user);
      expect((await captured()).payload).not.toHaveProperty('dueDate');
    });

    it('shows a picked day that is no shortcut on the date button with a ✕, and the ✕ clears it', async () => {
      const user = await thePage();

      // The coming Friday, which *Fri* used to light.
      aDate('2026-10-02');

      expect(chip(`Due ${dueDateLabel('2026-10-02')}`)).toBeVisible();
      expect([pressed('Today'), pressed('Tmrw'), pressed('+7d')]).toEqual([false, false, false]);
      await user.click(chip('Clear the due date'));
      expect(chip('Pick a due date')).toBeVisible();
      await captureANote(user);
      expect((await captured()).payload).not.toHaveProperty('dueDate');
    });

    it('lights the shortcut a picked day happens to be', async () => {
      await thePage();

      aDate('2026-10-07');

      expect(pressed('+7d')).toBe(true);
    });

    it('lights Tmrw when tomorrow is picked in the date picker', async () => {
      await thePage();

      aDate('2026-10-01');

      expect(pressed('Tmrw')).toBe(true);
    });
  });

  /**
   * "Read a due date you say when you capture, on your own calendar" (issue
   * 1077): what Capture sends says which calendar it was made on, kept or sent
   * at once. That a kept one keeps the zone it was captured in is the outbox's
   * (tests/unit/captureOutboxSender.test.tsx).
   */
  describe('a capture says which time zone it was made in', () => {
    afterEach(() => {
      vi.restoreAllMocks();
    });

    it.each([
      { situation: 'kept to send', store: undefined },
      { situation: 'sent at once where nothing can be kept', store: UNAVAILABLE },
    ])('$situation', async ({ store }) => {
      deviceIsIn('Europe/Brussels');
      const user = await thePage(store ? { store } : {});

      await user.type(box(), 'Send the invoice friday');
      await user.click(chip('Capture'));

      expect((await captured()).payload).toMatchObject({ timeZone: 'Europe/Brussels' });
    });
  });
  describe('priority and due date start empty for each note, and a refused capture keeps them', () => {
    beforeEach(() => {
      vi.useFakeTimers({ toFake: ['Date'], now: new Date(2026, 8, 30, 12) });
    });
    afterEach(() => {
      vi.useRealTimers();
    });

    it('resets both once a capture lands, while Where keeps its choice', async () => {
      const user = await thePage();
      await user.click(chip('Work'));
      await user.click(chip('High priority'));
      await user.click(chip('Today'));

      await user.type(box(), 'Send the invoice');
      await user.click(chip('Capture'));

      expect((await captured()).payload).toMatchObject({ priority: 'high', dueDate: '2026-09-30' });
      await waitFor(() => expect(chip('High priority')).toHaveAttribute('aria-pressed', 'false'));
      expect(chip('Today')).toHaveAttribute('aria-pressed', 'false');
      expect(chip('Work')).toHaveAttribute('aria-pressed', 'true');
    });

    it('keeps the note, the priority and the due date when a direct capture is refused', async () => {
      const user = await thePage({ store: UNAVAILABLE });
      held.refuses = new CommandRefused(404, 'That workspace is gone.');
      await user.click(chip('Normal priority'));
      await user.click(chip('+7d'));

      await user.type(box(), 'Send the invoice');
      await user.click(chip('Capture'));

      await screen.findByRole('alert');
      expect(box()).toHaveValue('Send the invoice');
      expect(chip('Normal priority')).toHaveAttribute('aria-pressed', 'true');
      expect(chip('+7d')).toHaveAttribute('aria-pressed', 'true');
    });

    it('sends them with a capture the outbox kept, and Put back returns them with the note', async () => {
      vi.mocked(sendCommand).mockRejectedValue(new CommandRefused(404, 'workspace ws-home not found'));
      const user = await thePage();
      await user.click(chip('Low priority'));
      await user.click(chip('Tmrw'));
      await user.type(box(), 'Send the invoice');
      await user.click(chip('Capture'));

      expect((await captured()).payload).toMatchObject({ priority: 'low', dueDate: '2026-10-01' });
      await screen.findByText('1 not sent');
      expect(chip('Low priority')).toHaveAttribute('aria-pressed', 'false');
      await user.click(screen.getByRole('button', { name: 'Put back' }));

      expect(box()).toHaveValue('Send the invoice');
      expect(chip('Low priority')).toHaveAttribute('aria-pressed', 'true');
      expect(chip('Tmrw')).toHaveAttribute('aria-pressed', 'true');
    });
  });

  describe('a Panel’s + opens Capture holding that Panel', () => {
    const FALCON = { panelId: 'p-falcon', name: 'Falcon', workspaceId: 'ws-work' };

    it('sets Where to the Panel’s Workspace and File on to the Panel, even under another Workspace', async () => {
      await thePage({ startsIn: 'ws-home', startsOn: FALCON });

      expect(chip('Work')).toHaveAttribute('aria-pressed', 'true');
      expect(chip('Any workspace')).toHaveAttribute('aria-pressed', 'false');
      expect(screen.getByRole('button', { name: 'Do not file on Falcon' })).toBeVisible();
    });

    it('files the note it captures on that Panel', async () => {
      const user = await thePage({ startsOn: FALCON });

      await user.type(box(), 'Reply to Bart');
      await user.click(chip('Capture'));

      expect((await captured()).payload).toMatchObject({ workspaceId: 'ws-work', panelIds: ['p-falcon'] });
    });
  });

  describe('a row’s Add a child item… and a heading’s + open Capture with chips that taking off drops', () => {
    const CHILD_OF_BART = { workspaceId: 'ws-work', dashboardId: 'd-today', parent: { id: 'item-bart', name: 'Reply to Bart' } };
    const UNDER_NATUUR = { panelId: 'p-falcon', name: 'Falcon', workspaceId: 'ws-work', dashboardId: 'd-today', category: 'Natuur' };
    const chipOff = (name: string) => screen.getByRole('button', { name });
    /** The undo bar's offer, and the Captured line's own Undo, which are two statuses each with an Undo. */
    const theBar = async () => (await screen.findByText(/added to Reply to Bart/)).closest('[role="status"]') as HTMLElement;
    const theLinesUndo = () => screen.getAllByRole('button', { name: 'Undo' }).find((button) => !button.closest('[role="status"]')?.textContent?.includes('added to'))!;

    it('with a parent: Where is its Workspace, File on is empty, and the chip says Child of the parent', async () => {
      await thePage({ startsIn: 'ws-home', startsOn: CHILD_OF_BART });

      expect(chip('Work')).toHaveAttribute('aria-pressed', 'true');
      expect(screen.getByText('Child of Reply to Bart')).toBeVisible();
      expect(screen.queryByRole('button', { name: /^Do not file on/ })).toBeNull();
    });

    it('with a parent: the kept note is sent inside it and filed on no Panel, and the parent opens on it', async () => {
      foldEveryParent();
      const user = await thePage({ startsOn: CHILD_OF_BART });

      await user.type(box(), 'Check the hinges');
      await user.click(chip('Capture'));

      const sent = (await captured()).payload;
      expect(sent).toMatchObject({ workspaceId: 'ws-work', parentId: 'item-bart' });
      expect(sent).not.toHaveProperty('panelIds');
      await waitFor(() => expect(unfoldedNow().has('item-bart')).toBe(true));
    });

    it('with a parent: the Captured line says where it went, and Undo puts the chip back with the note', async () => {
      const user = await thePage({ startsOn: CHILD_OF_BART });
      await user.type(box(), 'Check the hinges');
      await user.click(chip('Capture'));

      expect(await screen.findByText(/inside Reply to Bart/)).toBeVisible();
      expect(screen.queryByText('Child of Reply to Bart')).toBeNull();
      await user.click(theLinesUndo());

      expect(await screen.findByText('Child of Reply to Bart')).toBeVisible();
      expect(box()).toHaveValue('Check the hinges');
    });

    it('with a parent: the kept note is offered back in the undo bar, which dismisses it', async () => {
      const user = await thePage({ startsOn: CHILD_OF_BART });
      await user.type(box(), 'Check the hinges');
      await user.click(chip('Capture'));
      const offer = await theBar();
      expect(offer).toHaveTextContent('“Check the hinges” added to Reply to Bart');

      await user.click(within(offer).getByRole('button', { name: 'Undo' }));

      await waitFor(() => expect(vi.mocked(sendCommand).mock.calls.some(([name, payload]) => name === 'set_dismissed' && (payload as { dismissed?: boolean }).dismissed === true)).toBe(true));
    });

    it('taking the Child of chip off before keeping makes a plain capture, and the next note starts with no chip', async () => {
      const user = await thePage({ startsOn: CHILD_OF_BART });

      await user.click(chipOff('Not a child of Reply to Bart'));
      await user.type(box(), 'Check the hinges');
      await user.click(chip('Capture'));

      const sent = (await captured()).payload;
      expect(sent).not.toHaveProperty('parentId');
      expect(screen.queryByText('Child of Reply to Bart')).toBeNull();
    });

    it('choosing another Workspace drops the chip, since the parent is not in it', async () => {
      const user = await thePage({ startsOn: CHILD_OF_BART });

      await user.click(chip('Home'));

      expect(screen.queryByText('Child of Reply to Bart')).toBeNull();
    });

    it('with a heading: File on holds the Panel and the chip says Category with its name, sent as the note’s category', async () => {
      const user = await thePage({ startsOn: UNDER_NATUUR });
      expect(screen.getByText('Category Natuur')).toBeVisible();
      expect(screen.getByRole('button', { name: 'Do not file on Falcon' })).toBeVisible();

      await user.type(box(), 'Hagel in de zomer');
      await user.click(chip('Capture'));

      expect((await captured()).payload).toMatchObject({ panelIds: ['p-falcon'], category: 'Natuur' });
      expect((await captured()).payload).not.toHaveProperty('started');
    });

    it('with a heading in a board column: the column’s status goes with the note, and a stage with its id', async () => {
      const user = await thePage({ startsOn: { ...UNDER_NATUUR, column: { stageId: 'stage-beslist' } } });

      await user.type(box(), 'Hagel in de zomer');
      await user.click(chip('Capture'));

      expect((await captured()).payload).toMatchObject({ panelIds: ['p-falcon'], category: 'Natuur', started: true, stageId: 'stage-beslist' });
    });

    it('taking the Category chip off leaves the category empty and keeps the filing and the column', async () => {
      const user = await thePage({ startsOn: { ...UNDER_NATUUR, column: { stageId: 'stage-beslist' } } });

      await user.click(chipOff('No category Natuur'));
      await user.type(box(), 'Hagel in de zomer');
      await user.click(chip('Capture'));

      const sent = (await captured()).payload;
      expect(sent).toMatchObject({ panelIds: ['p-falcon'], started: true, stageId: 'stage-beslist' });
      expect(sent).not.toHaveProperty('category');
    });

    it('takes the column’s status away with the Panel, since a column is a Panel’s', async () => {
      const user = await thePage({ startsOn: { ...UNDER_NATUUR, column: { stageId: 'stage-beslist' } } });

      await user.click(screen.getByRole('button', { name: 'Do not file on Falcon' }));
      await user.type(box(), 'Hagel in de zomer');
      await user.click(chip('Capture'));

      const sent = (await captured()).payload;
      expect(sent).not.toHaveProperty('started');
      expect(sent).not.toHaveProperty('stageId');
    });

    it('sends no column status to another Panel chosen in its place', async () => {
      const user = await thePage({ startsOn: { ...UNDER_NATUUR, column: {} }, mostUsed: () => Promise.resolve(USED) });

      await user.click(screen.getByRole('button', { name: 'Do not file on Falcon' }));
      await user.click(await mostUsedButton('Later ▸ Reading list'));
      await user.type(box(), 'Hagel in de zomer');
      await user.click(chip('Capture'));

      const sent = (await captured()).payload;
      expect(sent).toMatchObject({ panelIds: ['p-reading'] });
      expect(sent).not.toHaveProperty('started');
    });
  });

  /** The account's most-used Panels as the server counts them: Falcon most today, Reading list most this week, Garden at Home. */
  const USED = {
    panels: [
      { panelId: 'p-reading', panelName: 'Reading list', dashboardName: 'Later', workspaceId: 'ws-work', lastDay: 0, lastWeek: 6, lastFiledAt: '2026-11-11T09:00:00.000Z' },
      { panelId: 'p-falcon', panelName: 'Falcon', dashboardName: 'Today', workspaceId: 'ws-work', lastDay: 2, lastWeek: 3, lastFiledAt: '2026-11-13T08:00:00.000Z' },
      { panelId: 'p-garden', panelName: 'Garden', dashboardName: 'House', workspaceId: 'ws-home', lastDay: 5, lastWeek: 9, lastFiledAt: '2026-11-13T07:00:00.000Z' },
    ],
  };
  /** The buttons under File on, as each names its Dashboard and Panel, and whether it is lit. */
  const mostUsedButtons = () => {
    const row = screen.queryByRole('group', { name: 'Most used Panels' });
    return row
      ? within(row)
          .getAllByRole('button')
          .map((button) => `${button.getAttribute('title')}${button.getAttribute('aria-pressed') === 'true' ? ' (lit)' : ''}`)
      : [];
  };
  const mostUsedButton = (path: string) => within(screen.getByRole('group', { name: 'Most used Panels' })).getByRole('button', { name: path });

  describe('a most-used Panel’s button puts it on File on, and takes it off again', () => {
    it('adds the Panel as a chip and lights the button, files the note on it, and a second click takes it off', async () => {
      const user = await thePage({ startsIn: 'ws-work', mostUsed: () => Promise.resolve(USED) });
      await waitFor(() => expect(mostUsedButtons()).toEqual(['Today ▸ Falcon', 'Later ▸ Reading list']));

      await user.click(mostUsedButton('Later ▸ Reading list'));

      expect(screen.getByRole('button', { name: 'Do not file on Reading list' })).toBeVisible();
      expect(mostUsedButtons()).toEqual(['Today ▸ Falcon', 'Later ▸ Reading list (lit)']);

      await user.click(mostUsedButton('Later ▸ Reading list'));

      expect(screen.queryByRole('button', { name: 'Do not file on Reading list' })).toBeNull();
      expect(mostUsedButtons()).toEqual(['Today ▸ Falcon', 'Later ▸ Reading list']);

      await user.click(mostUsedButton('Today ▸ Falcon'));
      await user.type(box(), 'Reply to Bart');
      await user.click(chip('Capture'));
      expect((await captured()).payload).toMatchObject({ workspaceId: 'ws-work', panelIds: ['p-falcon'] });
    });

    it('unlights the button when its chip is removed from the field', async () => {
      const user = await thePage({ startsIn: 'ws-work', mostUsed: () => Promise.resolve(USED) });
      await user.click(await screen.findByRole('button', { name: 'Today ▸ Falcon' }));

      await user.click(screen.getByRole('button', { name: 'Do not file on Falcon' }));

      expect(mostUsedButtons()).toEqual(['Today ▸ Falcon', 'Later ▸ Reading list']);
    });

    it('asks for the most-used Panels again once a note filed with a button is undone', async () => {
      const mostUsed = vi.fn(() => Promise.resolve(USED));
      const user = await thePage({ startsIn: 'ws-work', mostUsed });
      await user.click(await screen.findByRole('button', { name: 'Today ▸ Falcon' }));
      await user.type(box(), 'Reply to Bart');
      await user.click(chip('Capture'));
      await captured();
      await settled();
      const asked = mostUsed.mock.calls.length;

      await user.click(undoButton());

      await waitFor(() => expect(box()).toHaveValue('Reply to Bart'));
      await waitFor(() => expect(mostUsed.mock.calls.length).toBeGreaterThan(asked));
    });

    it('starts lit for the Panel whose + opened Capture', async () => {
      await thePage({ startsOn: { panelId: 'p-falcon', name: 'Falcon', workspaceId: 'ws-work' }, mostUsed: () => Promise.resolve(USED) });

      await waitFor(() => expect(mostUsedButtons()).toEqual(['Today ▸ Falcon (lit)', 'Later ▸ Reading list']));
    });

    it('draws no row when no Panel of the Workspace was used this week', async () => {
      await thePage({ startsIn: 'ws-work', mostUsed: () => Promise.resolve({ panels: USED.panels.slice(2) }) });
      await settled();

      expect(screen.queryByRole('group', { name: 'Most used Panels' })).toBeNull();
    });
  });

  describe('under Any workspace the buttons span Workspaces, each with a dot in its Workspace’s colour, and a click settles Where', () => {
    /** The colour of the dot before each button's Dashboard, or none. */
    const dots = () =>
      within(screen.getByRole('group', { name: 'Most used Panels' }))
        .getAllByRole('button')
        .map((button) => (button.querySelector('[aria-hidden="true"]') as HTMLElement | null)?.style.backgroundColor ?? null);

    it('offers the top three of every Workspace with dots, and none once Where is a Workspace', async () => {
      const user = await thePage({ startsIn: null, mostUsed: () => Promise.resolve(USED) });
      await waitFor(() => expect(mostUsedButtons()).toEqual(['Home ▸ House ▸ Garden', 'Work ▸ Later ▸ Reading list', 'Work ▸ Today ▸ Falcon']));
      expect(dots()).toEqual(['rgb(63, 143, 120)', 'rgb(111, 98, 181)', 'rgb(111, 98, 181)']);

      await user.click(within(screen.getByRole('group', { name: 'Where' })).getByRole('button', { name: 'Work' }));

      expect(mostUsedButtons()).toEqual(['Today ▸ Falcon', 'Later ▸ Reading list']);
      expect(dots()).toEqual([null, null]);
    });

    it('settles Where on the Panel’s Workspace and narrows the row, and a second click takes the chip off and leaves Where', async () => {
      const user = await thePage({ startsIn: null, mostUsed: () => Promise.resolve(USED) });

      await user.click(await screen.findByRole('button', { name: 'Work ▸ Today ▸ Falcon' }));

      expect(within(screen.getByRole('group', { name: 'Where' })).getByRole('button', { name: 'Work' })).toHaveAttribute('aria-pressed', 'true');
      expect(screen.getByRole('button', { name: 'Do not file on Falcon' })).toBeVisible();
      expect(mostUsedButtons()).toEqual(['Today ▸ Falcon (lit)', 'Later ▸ Reading list']);
      expect(dots()).toEqual([null, null]);

      await user.click(mostUsedButton('Today ▸ Falcon'));

      expect(screen.queryByRole('button', { name: 'Do not file on Falcon' })).toBeNull();
      expect(within(screen.getByRole('group', { name: 'Where' })).getByRole('button', { name: 'Work' })).toHaveAttribute('aria-pressed', 'true');
      expect(mostUsedButtons()).toEqual(['Today ▸ Falcon', 'Later ▸ Reading list']);
    });
  });

  describe('the most-used buttons draw the last answer kept on this device at once, and offline', () => {
    const NOW = Date.UTC(2026, 10, 13, 12);
    /** What the open restores into the page's client from this device: the answer saved an hour ago. */
    const savedAnHourAgo = async (client: QueryClient) => {
      await saveRead({ queryKey: ['mostUsedPanels'], data: { panels: USED.panels.slice(0, 1) }, savedAt: NOW - 60 * 60 * 1000 });
      await restoreSavedReads(client, NOW);
    };

    it('draws the saved answer while the server is slow, and the server’s once it answers', async () => {
      let answer: (value: unknown) => void = () => {};
      await thePage({ startsIn: 'ws-work', beforeDrawing: savedAnHourAgo, mostUsed: () => new Promise((resolve) => (answer = resolve)) });

      expect(mostUsedButtons()).toEqual(['Later ▸ Reading list']);

      await act(async () => answer(USED));
      await waitFor(() => expect(mostUsedButtons()).toEqual(['Today ▸ Falcon', 'Later ▸ Reading list']));
    });

    it.each([
      { situation: 'with an answer saved', beforeDrawing: savedAnHourAgo, drawn: ['Later ▸ Reading list'] },
      { situation: 'with none saved', beforeDrawing: undefined, drawn: [] },
    ])('offline, draws what was saved $situation', async ({ beforeDrawing, drawn }) => {
      // Offline is a read that never reaches the server.
      await thePage({ startsIn: 'ws-work', beforeDrawing, mostUsed: () => Promise.reject(new WorkingOffline()) });
      await settled();

      expect(mostUsedButtons()).toEqual(drawn);
    });
  });

  /**
   * Whoever opened Capture from a Panel's + closes it on hearing this, so it
   * is said only once a note is kept - never as Capture is pressed, which a
   * refused note would have left in a window that was already gone. That the
   * window and the page close on it is tests/unit/pages/header-capture.test.tsx
   * and CapturePage.test.tsx.
   */
  describe('a note kept on this device, or by the server, is said to whoever opened Capture, and a note not kept is not', () => {
    const FALCON = { panelId: 'p-falcon', name: 'Falcon', workspaceId: 'ws-work' };

    it.each([
      { situation: 'written to the outbox on this device', store: undefined },
      { situation: 'kept by the server where the outbox cannot be written', store: UNAVAILABLE },
    ])('is said once a note is $situation', async ({ store }) => {
      const onKept = vi.fn();
      const user = await thePage({ startsOn: FALCON, onKept, ...(store ? { store } : {}) });

      await user.type(box(), 'Reply to Bart');
      await user.click(chip('Capture'));

      await waitFor(() => expect(onKept).toHaveBeenCalledTimes(1));
    });

    it('is not said while the server has neither kept nor refused a note the outbox could not take', async () => {
      const onKept = vi.fn();
      const user = await thePage({ startsOn: FALCON, onKept, store: UNAVAILABLE, heldMutation: true });

      await user.type(box(), 'Reply to Bart');
      await user.click(chip('Capture'));
      await settled();

      expect(onKept).not.toHaveBeenCalled();
      held.settle();
      await waitFor(() => expect(onKept).toHaveBeenCalledTimes(1));
    });

    it('is not said for a note the outbox could not take and the server refused, which stays in the box with the reason', async () => {
      const onKept = vi.fn();
      const user = await thePage({ startsOn: FALCON, onKept, store: UNAVAILABLE });
      held.refuses = new CommandRefused(404, 'That workspace is gone.');

      await user.type(box(), 'Reply to Bart');
      await user.click(chip('Capture'));

      expect(await screen.findByRole('alert')).toHaveTextContent('That workspace is gone.');
      expect(box()).toHaveValue('Reply to Bart');
      expect(onKept).not.toHaveBeenCalled();
    });

    it('is not said while a file the server refused is named under the box, the note itself kept', async () => {
      vi.mocked(uploadAttachment).mockRejectedValue(new CommandRefused(415, '"doc.pdf" could not be attached.'));
      const onKept = vi.fn();
      const user = await thePage({ startsOn: FALCON, onKept, store: UNAVAILABLE });
      fireEvent.drop(box(), carrying(aFile('doc.pdf', 'application/pdf')));
      await screen.findByText('doc.pdf');
      await user.type(box(), 'Reply to Bart');

      await user.click(chip('Capture'));

      expect(await screen.findByText('"doc.pdf" could not be attached.')).toBeVisible();
      expect(capturedCalls()).toHaveLength(1);
      expect(onKept).not.toHaveBeenCalled();
    });

    it('is said once every file is on the Item the server kept', async () => {
      const onKept = vi.fn();
      const user = await thePage({ startsOn: FALCON, onKept, store: UNAVAILABLE });
      fireEvent.drop(box(), carrying(aFile('doc.pdf', 'application/pdf')));
      await screen.findByText('doc.pdf');
      await user.type(box(), 'Reply to Bart');

      await user.click(chip('Capture'));

      await waitFor(() => expect(onKept).toHaveBeenCalledTimes(1));
      expect(uploadAttachment).toHaveBeenCalledTimes(1);
    });

    it('is not said for an empty note, which captures nothing', async () => {
      const onKept = vi.fn();
      const user = await thePage({ startsOn: FALCON, onKept });

      await user.type(box(), '   ');
      fireEvent.submit(box().closest('form')!);
      await settled();

      expect(capturedCalls()).toHaveLength(0);
      expect(onKept).not.toHaveBeenCalled();
    });
  });

  /**
   * "File a note on Panels from Capture, skipping the Inbox" (issue 1101). The
   * search is over snapshots the page already holds, so each rule here is what
   * is offered and what is then sent; that a filed capture really lands on its
   * Panel is the walk in tests/e2e/capture.test.ts, and the filing itself is
   * apps/api/tests/integration/http/capture-on-panels.test.ts.
   */
  describe('File on searches the right Panels and files the note on those chosen', () => {
    /** Opens the line's search, which is fetched on first focus, and answers it. */
    async function searching(user: Awaited<ReturnType<typeof thePage>>) {
      await user.click(screen.getByLabelText('Find a Panel to file on'));
      return screen.findByRole('searchbox', { name: 'Find a Panel to file on' });
    }
    const offered = () =>
      within(screen.getByRole('list', { name: 'Panels to file on' }))
        .queryAllByRole('button')
        .map((button) => button.textContent);

    it.each([
      {
        situation: 'a Workspace is chosen',
        choose: 'Work',
        expected: ['FalconToday', 'Reading listLater'],
      },
      {
        situation: 'Any workspace is chosen, each Panel naming its Workspace',
        choose: 'Any workspace',
        expected: ['FalconWork ▸ Today', 'Reading listWork ▸ Later', 'GardenHome ▸ House'],
      },
    ])('offers the Panels of Items in scope when $situation, and never a Filter', async ({ choose, expected }) => {
      const user = await thePage();
      await user.click(chip(choose));

      await searching(user);

      await waitFor(() => expect(offered()).toEqual(expected));
    });

    it('settles the Workspace on the first Panel picked under Any workspace, and narrows the search to it', async () => {
      const user = await thePage();
      await searching(user);
      await waitFor(() => expect(offered()).toContain('GardenHome ▸ House'));

      await user.click(within(screen.getByRole('list', { name: 'Panels to file on' })).getByRole('button', { name: /Garden/ }));

      expect(chip('Home')).toHaveAttribute('aria-pressed', 'true');
      expect(chip('Any workspace')).toHaveAttribute('aria-pressed', 'false');
      expect(screen.getByRole('button', { name: 'Do not file on Garden' })).toBeVisible();
      await searching(user);
      await waitFor(() => expect(offered()).toEqual([]));
    });

    it('adds the top match as a chip on Enter with text typed, and several may be added', async () => {
      const user = await thePage();
      await user.click(chip('Work'));
      const search = await searching(user);
      await waitFor(() => expect(offered().length).toBeGreaterThan(0));

      await user.type(search, 'la{Enter}');
      await user.type(search, 'falc{Enter}');

      expect(screen.getByRole('button', { name: 'Do not file on Reading list' })).toBeVisible();
      expect(screen.getByRole('button', { name: 'Do not file on Falcon' })).toBeVisible();
      // Enter added a Panel and did not capture anything.
      expect(everythingAsked()).toEqual([]);
    });

    it('adds nothing on Enter with nothing typed', async () => {
      const user = await thePage();
      await user.click(chip('Work'));
      const search = await searching(user);
      await waitFor(() => expect(offered().length).toBeGreaterThan(0));

      await user.type(search, '{Enter}');

      expect(screen.queryByRole('button', { name: /Do not file on/ })).toBeNull();
    });

    it('says which Workspace is left out when it has not been read and there is no connection', async () => {
      const user = await thePage();
      held.snapshots = { 'ws-work': WORK_SNAPSHOT };
      await searching(user);

      expect(await screen.findByText('Not read yet, so left out: Home.')).toBeVisible();
      await waitFor(() => expect(offered()).toEqual(['FalconWork ▸ Today', 'Reading listWork ▸ Later']));
    });

    it.each([
      { situation: 'one Panel', picks: ['Falcon'], expected: ['p-falcon'] },
      { situation: 'two Panels', picks: ['Falcon', 'Reading list'], expected: ['p-falcon', 'p-reading'] },
      { situation: 'none', picks: [] as string[], expected: undefined },
    ])('sends a capture filed on $situation', async ({ picks, expected }) => {
      const user = await thePage();
      await user.click(chip('Work'));
      if (picks.length > 0) {
        for (const name of picks) {
          await searching(user);
          await user.click(within(await screen.findByRole('list', { name: 'Panels to file on' })).getByRole('button', { name: new RegExp(name) }));
        }
      }
      await user.type(box(), 'Send the invoice');
      await user.click(chip('Capture'));

      const { payload } = await captured();
      expect(payload.panelIds).toEqual(expected);
      // Empty again for the next note.
      await waitFor(() => expect(screen.queryByRole('button', { name: /^Do not file on/ })).toBeNull());
    });

    describe('says why a note cannot be filed on Panels of two stage lists, keeping it open to fix ("One flow per Item", issue 1994)', () => {
      const staged = (listOfReading: string | null) => ({
        ...WORK_SNAPSHOT,
        panels: [
          { ...aPanelOf('p-falcon', 'Falcon', 'd-today'), stageListId: 'quiz-list' },
          { ...aPanelOf('p-reading', 'Reading list', 'd-later'), stageListId: listOfReading },
        ],
      });
      async function fileOnBoth(user: Awaited<ReturnType<typeof thePage>>) {
        await user.click(chip('Work'));
        for (const name of ['Falcon', 'Reading list']) {
          await user.click(screen.getByLabelText('Find a Panel to file on'));
          const list = await screen.findByRole('list', { name: 'Panels to file on' }, { timeout: 5000 });
          await user.click(await within(list).findByRole('button', { name: new RegExp(name) }, { timeout: 5000 }));
        }
      }

      it('shows the reason under File on and keeps the note instead of sending it', async () => {
        const user = await thePage();
        held.snapshots = { 'ws-work': staged('tasks-list'), 'ws-home': HOME_SNAPSHOT };
        await fileOnBoth(user);
        await user.type(box(), 'Send the invoice');

        await user.click(chip('Capture'));

        const why = 'Falcon and Reading list follow different stages, and an Item can be on one board with stages only. Name one of them.';
        expect(await screen.findAllByText(why)).not.toHaveLength(0);
        expect(capturedCalls()).toEqual([]);
        expect(box()).toHaveValue('Send the invoice');
      });

      it('sends it where the two Panels follow one list', async () => {
        const user = await thePage();
        held.snapshots = { 'ws-work': staged('quiz-list'), 'ws-home': HOME_SNAPSHOT };
        await fileOnBoth(user);
        await user.type(box(), 'Send the invoice');

        await user.click(chip('Capture'));

        expect((await captured()).payload.panelIds).toEqual(['p-falcon', 'p-reading']);
      });

      it('sends it where one Panel has no stages', async () => {
        const user = await thePage();
        held.snapshots = { 'ws-work': staged(null), 'ws-home': HOME_SNAPSHOT };
        await fileOnBoth(user);
        await user.type(box(), 'Send the invoice');

        await user.click(chip('Capture'));

        expect((await captured()).payload.panelIds).toEqual(['p-falcon', 'p-reading']);
      });
    });

    it('takes a Panel off the capture with its ✕, and drops the Panels of a Workspace left for another', async () => {
      const user = await thePage();
      await user.click(chip('Work'));
      await searching(user);
      await user.click(within(await screen.findByRole('list', { name: 'Panels to file on' })).getByRole('button', { name: /Falcon/ }));
      await user.click(screen.getByRole('button', { name: 'Do not file on Falcon' }));
      expect(screen.queryByRole('button', { name: 'Do not file on Falcon' })).toBeNull();

      await searching(user);
      await user.click(within(screen.getByRole('list', { name: 'Panels to file on' })).getByRole('button', { name: /Reading list/ }));
      await user.click(chip('Home'));

      expect(screen.queryByRole('button', { name: /^Do not file on/ })).toBeNull();
    });

    it('keeps the Panels with a capture that cannot be sent yet, and sends them with it once connected', async () => {
      vi.mocked(sendCommand).mockRejectedValueOnce(new TypeError('Failed to fetch'));
      const user = await thePage();
      await user.click(chip('Work'));
      await searching(user);
      await user.click(within(await screen.findByRole('list', { name: 'Panels to file on' })).getByRole('button', { name: /Falcon/ }));
      await user.type(box(), 'Send the invoice');
      await user.click(chip('Capture'));
      await waitFor(() => expect(capturedCalls().length).toBe(1));
      await screen.findByText('1 waiting to send');

      await act(async () => {
        await user.outbox.send();
      });

      const sent = capturedCalls();
      expect(sent.map((call) => call.payload.panelIds)).toEqual([['p-falcon'], ['p-falcon']]);
      expect(sent[1]!.payload.commandId).toBe(sent[0]!.payload.commandId);
    });

    describe('+ New panel makes a Panel that does not exist yet, and files the note on it', () => {
      const typeInto = async (user: Awaited<ReturnType<typeof thePage>>, text: string) => {
        const search = await searching(user);
        await user.type(search, text);
        return search;
      };
      const madePanels = () =>
        vi
          .mocked(sendCommand)
          .mock.calls.filter(([name]) => name === 'add_panel')
          .map(([, payload]) => payload as Record<string, unknown>);

      it.each([
        {
          situation: 'a plain name',
          typed: 'Invoices',
          choose: 'Work',
          made: { workspaceId: 'ws-work', dashboardId: 'd-today', name: 'Invoices' },
        },
        {
          situation: 'Dashboard ▸ Name',
          typed: 'Later ▸ Invoices',
          choose: 'Work',
          made: { workspaceId: 'ws-work', dashboardId: 'd-later', name: 'Invoices' },
        },
        {
          situation: 'Workspace ▸ Dashboard ▸ Name under Any workspace',
          typed: 'Home ▸ House ▸ Invoices',
          choose: 'Any workspace',
          made: { workspaceId: 'ws-home', dashboardId: 'd-house', name: 'Invoices' },
        },
      ])('makes a Panel from $situation, adds it as a chip and files the capture on it', async ({ typed, choose, made }) => {
        const user = await thePage();
        await user.click(chip(choose));
        await typeInto(user, typed);

        await user.click(await screen.findByRole('button', { name: /^\+ New panel “Invoices”/ }));

        expect(await screen.findByRole('button', { name: 'Do not file on Invoices' })).toBeVisible();
        expect(madePanels()).toEqual([expect.objectContaining({ ...made, kind: 'items' })]);
        // The Workspace it was made in is where the capture now goes.
        expect(chip(made.workspaceId === 'ws-home' ? 'Home' : 'Work')).toHaveAttribute('aria-pressed', 'true');
        await user.type(box(), 'Send the invoice');
        await user.click(chip('Capture'));
        const { payload } = await captured();
        expect(payload.panelIds).toEqual([madePanels()[0]!.panelId]);
      });

      it('asks for the whole path, and makes nothing, where a plain name has no Dashboard to go on', async () => {
        const user = await thePage();
        await typeInto(user, 'Invoices');

        const option = await screen.findByRole('button', { name: /^\+ New panel: / });

        expect(option).toBeDisabled();
        expect(option).toHaveTextContent('Say where: Workspace ▸ Dashboard ▸ Name.');
        expect(madePanels()).toEqual([]);
      });

      it('says the name is refused under the field, keeps what was typed and adds no chip', async () => {
        vi.mocked(sendCommand).mockRejectedValueOnce(new CommandRefused(409, 'A panel called Invoices is already on Today'));
        const user = await thePage();
        await user.click(chip('Work'));
        const search = await typeInto(user, 'Invoices');

        await user.click(await screen.findByRole('button', { name: /^\+ New panel “Invoices”/ }));

        expect(await screen.findByRole('alert')).toHaveTextContent('A panel called Invoices is already on Today');
        expect(search).toHaveValue('Invoices');
        expect(screen.queryByRole('button', { name: /^Do not file on/ })).toBeNull();
      });

      it('is shown unavailable, and says it needs a connection, while offline', async () => {
        const online = vi.spyOn(navigator, 'onLine', 'get').mockReturnValue(false);
        try {
          const user = await thePage();
          await user.click(chip('Work'));
          await typeInto(user, 'Invoices');

          const option = await screen.findByRole('button', { name: /^\+ New panel “Invoices”/ });

          expect(option).toBeDisabled();
          expect(option).toHaveTextContent('Needs a connection to make a Panel.');
          await user.click(option);
          expect(madePanels()).toEqual([]);
        } finally {
          online.mockRestore();
        }
      });
    });

    it('returns the Panels to the box with a refused capture it puts back', async () => {
      vi.mocked(sendCommand).mockRejectedValue(new CommandRefused(404, 'workspace ws-work not found'));
      const user = await thePage();
      await user.click(chip('Work'));
      await searching(user);
      await user.click(within(await screen.findByRole('list', { name: 'Panels to file on' })).getByRole('button', { name: /Falcon/ }));
      await user.type(box(), 'Send the invoice');
      await user.click(chip('Capture'));
      await screen.findByText('1 not sent');
      expect(screen.queryByRole('button', { name: 'Do not file on Falcon' })).toBeNull();

      await user.click(screen.getByRole('button', { name: 'Put back' }));

      expect(screen.getByRole('button', { name: 'Do not file on Falcon' })).toBeVisible();
    });
  });

  describe('File on closes its list once a Panel is picked, and opens it again on a click or a letter', () => {
    const field = () => screen.getByLabelText('Find a Panel to file on');
    /** jsdom reports no window focus, which a blur is read against. */
    let windowFocused: ReturnType<typeof vi.spyOn>;
    beforeEach(() => {
      windowFocused = vi.spyOn(document, 'hasFocus').mockReturnValue(true);
    });
    afterEach(() => windowFocused.mockRestore());
    const openList = async (user: Awaited<ReturnType<typeof thePage>>) => {
      await user.click(field());
      return screen.findByRole('searchbox', { name: 'Find a Panel to file on' });
    };
    const list = () => screen.queryByRole('list', { name: 'Panels to file on' });
    const pickFrom = async (user: Awaited<ReturnType<typeof thePage>>, name: RegExp) => {
      await user.click(within(await screen.findByRole('list', { name: 'Panels to file on' })).getByRole('button', { name }));
    };
    const closedOnAFiledPanel = async () => {
      const user = await thePage();
      await user.click(chip('Work'));
      await openList(user);
      await pickFrom(user, /Falcon/);
      return user;
    };

    describe('picking a Panel closes the list and leaves the cursor on Add another Panel…', () => {
      it('closes on a click on a Panel', async () => {
        await closedOnAFiledPanel();

        expect(screen.getByRole('button', { name: 'Do not file on Falcon' })).toBeVisible();
        expect(list()).toBeNull();
        expect(field()).toHaveAttribute('placeholder', 'Add another Panel…');
        expect(field()).toHaveFocus();
      });

      it('closes on Enter on the top match', async () => {
        const user = await thePage();
        await user.click(chip('Work'));
        const search = await openList(user);

        await user.type(search, 'falc{Enter}');

        expect(screen.getByRole('button', { name: 'Do not file on Falcon' })).toBeVisible();
        expect(list()).toBeNull();
        expect(field()).toHaveFocus();
      });

      it('closes once + New panel has made the Panel, and not before', async () => {
        const user = await thePage();
        await user.click(chip('Work'));
        const search = await openList(user);
        await user.type(search, 'Invoices');

        await user.click(await screen.findByRole('button', { name: /^\+ New panel “Invoices”/ }));

        expect(await screen.findByRole('button', { name: 'Do not file on Invoices' })).toBeVisible();
        expect(list()).toBeNull();
        expect(field()).toHaveFocus();
      });

      it('stays open with the text and the refusal where + New panel is refused', async () => {
        vi.mocked(sendCommand).mockRejectedValueOnce(new CommandRefused(409, 'A panel called Invoices is already on Today'));
        const user = await thePage();
        await user.click(chip('Work'));
        const search = await openList(user);
        await user.type(search, 'Invoices');

        await user.click(await screen.findByRole('button', { name: /^\+ New panel “Invoices”/ }));

        expect(await screen.findByRole('alert')).toHaveTextContent('A panel called Invoices is already on Today');
        expect(list()).not.toBeNull();
        expect(search).toHaveValue('Invoices');
      });
    });

    describe('the closed field opens on a click or a typed letter, and focus alone does not open it', () => {
      it('opens on a click, with nothing typed yet', async () => {
        const user = await closedOnAFiledPanel();

        const search = await openList(user);

        expect(search).toHaveValue('');
        await waitFor(() => expect(within(list()!).getAllByRole('button').length).toBeGreaterThan(0));
      });

      it('opens on a letter, which starts the search and filters the list', async () => {
        const user = await closedOnAFiledPanel();

        await user.keyboard('r');

        const search = await screen.findByRole('searchbox', { name: 'Find a Panel to file on' });
        expect(search).toHaveValue('r');
        const options = within(list()!).getAllByRole('button').map((button) => button.textContent);
        expect(options).toContain('Reading listLater');
        expect(options).not.toContain('FalconToday');
      });

      it('stays closed when the field is reached by Tab', async () => {
        const user = await thePage();
        await user.click(chip('Work'));
        await user.click(box());

        for (let presses = 0; presses < 20 && document.activeElement !== field(); presses++) await user.tab();
        expect(field()).toHaveFocus();
        await settled();

        expect(list()).toBeNull();
        expect(list()).toBeNull();
      });

      it('leaves Enter on the closed field to capture, as it does today', async () => {
        const user = await closedOnAFiledPanel();
        await user.type(box(), 'Send the invoice');
        field().focus();

        await user.keyboard('{Enter}');

        const { payload } = await captured();
        expect(payload.panelIds).toEqual(['p-falcon']);
      });
    });

    describe('leaving the list without a pick closes it and drops what was typed', () => {
      it('closes on a click outside, and reopens empty', async () => {
        const user = await thePage();
        await user.click(chip('Work'));
        const search = await openList(user);
        await user.type(search, 're');

        await user.click(box());

        expect(list()).toBeNull();
        expect(screen.queryByRole('button', { name: /^Do not file on/ })).toBeNull();
        expect(await openList(user)).toHaveValue('');
      });

      it('closes on Tab past the last option', async () => {
        const user = await thePage();
        await user.click(chip('Work'));
        const search = await openList(user);
        await user.type(search, 'a');
        await waitFor(() => expect(within(list()!).getAllByRole('button').length).toBeGreaterThan(0));
        const options = within(list()!).getAllByRole('button');

        options[options.length - 1]!.focus();
        await user.tab();

        expect(list()).toBeNull();
      });

      it('stays open while focus moves from the search into its own options', async () => {
        const user = await thePage();
        await user.click(chip('Work'));
        const search = await openList(user);
        await user.type(search, 'a');
        await waitFor(() => expect(within(list()!).getAllByRole('button').length).toBeGreaterThan(0));

        await user.tab();

        expect(within(list()!).getAllByRole('button')[0]).toHaveFocus();
        expect(list()).not.toBeNull();
      });
    });

    describe('a pick or a refusal that arrives late does not disturb what is on screen', () => {
      const typeAndMake = async (user: Awaited<ReturnType<typeof thePage>>, text: string) => {
        await user.click(chip('Work'));
        const search = await openList(user);
        await user.type(search, text);
        return search;
      };

      it('shows no refusal on a list reopened after the refused + New panel arrived late', async () => {
        let refuse: (error: Error) => void = () => {};
        vi.mocked(sendCommand).mockImplementationOnce(() => new Promise((_, reject) => (refuse = reject)));
        const user = await thePage();
        await typeAndMake(user, 'Invoices');
        await user.click(await screen.findByRole('button', { name: /^\+ New panel “Invoices”/ }));
        await user.click(box());
        expect(list()).toBeNull();

        await act(async () => refuse(new CommandRefused(409, 'A panel called Invoices is already on Today')));
        await openList(user);

        expect(screen.queryByRole('alert')).toBeNull();
      });

      it('does not pull the cursor back from the note when the Panel is made after it was left', async () => {
        let made: (value: { ok: true; applied: true }) => void = () => {};
        vi.mocked(sendCommand).mockImplementationOnce(() => new Promise((resolve) => (made = resolve)));
        const user = await thePage();
        await typeAndMake(user, 'Invoices');
        await user.click(await screen.findByRole('button', { name: /^\+ New panel “Invoices”/ }));
        await user.click(box());

        await act(async () => made({ ok: true, applied: true }));

        expect(await screen.findByRole('button', { name: 'Do not file on Invoices' })).toBeVisible();
        expect(box()).toHaveFocus();
      });

      it('chips a Panel made after the list was reopened empty, and leaves the list and the cursor alone', async () => {
        let made: (value: { ok: true; applied: true }) => void = () => {};
        vi.mocked(sendCommand).mockImplementationOnce(() => new Promise((resolve) => (made = resolve)));
        const user = await thePage();
        await typeAndMake(user, 'Invoices');
        await user.click(await screen.findByRole('button', { name: /^\+ New panel “Invoices”/ }));
        await user.click(box());
        const reopened = await openList(user);
        await user.type(reopened, 'Gar');

        await act(async () => made({ ok: true, applied: true }));

        expect(await screen.findByRole('button', { name: 'Do not file on Invoices' })).toBeVisible();
        expect(list()).not.toBeNull();
        expect(reopened).toHaveValue('Gar');
        expect(reopened).toHaveFocus();
      });

      it('says in the undo bar that the Panel was not made when it is refused after the list was left', async () => {
        let refuse: (error: Error) => void = () => {};
        vi.mocked(sendCommand).mockImplementationOnce(() => new Promise((_, reject) => (refuse = reject)));
        const user = await thePage();
        await typeAndMake(user, 'Invoices');
        await user.click(await screen.findByRole('button', { name: /^\+ New panel “Invoices”/ }));
        await user.click(box());

        await act(async () => refuse(new CommandRefused(409, 'A panel called Invoices is already on Today')));

        expect(await screen.findByText(/The panel “Invoices” was not added\./)).toBeVisible();
        expect(screen.queryByRole('button', { name: 'Do not file on Invoices' })).toBeNull();
      });

      it('keeps the list and the text, and still shows the refusal, when + New panel is pressed from the keyboard', async () => {
        vi.mocked(sendCommand).mockRejectedValueOnce(new CommandRefused(409, 'A panel called Invoices is already on Today'));
        const user = await thePage();
        const search = await typeAndMake(user, 'Invoices');
        const option = await screen.findByRole('button', { name: /^\+ New panel “Invoices”/ });
        option.focus();

        await user.keyboard('{Enter}');

        expect(await screen.findByRole('alert')).toHaveTextContent('already on Today');
        expect(list()).not.toBeNull();
        expect(search).toHaveValue('Invoices');
      });
    });

    describe('the list stays open while the window loses focus or its own text is pressed', () => {
      it('keeps the list and the typed text when the window loses focus', async () => {
        const user = await thePage();
        await user.click(chip('Work'));
        const search = await openList(user);
        await user.type(search, 're');

        windowFocused.mockReturnValue(false);
        act(() => search.blur());

        expect(list()).not.toBeNull();
        expect(search).toHaveValue('re');
      });

      it('keeps the list when the refusal under it is pressed', async () => {
        vi.mocked(sendCommand).mockRejectedValueOnce(new CommandRefused(409, 'A panel called Invoices is already on Today'));
        const user = await thePage();
        await user.click(chip('Work'));
        const search = await openList(user);
        await user.type(search, 'Invoices');
        await user.click(await screen.findByRole('button', { name: /^\+ New panel “Invoices”/ }));

        await user.click(await screen.findByRole('alert'));

        expect(list()).not.toBeNull();
        expect(search).toHaveValue('Invoices');
      });
    });

    describe('the closed field opens on a click without a pointer press, and a typed character, and the options wait while Capture is busy', () => {
      it('does not open the placeholder or its fallback while Capture is busy', async () => {
        const user = await thePage({ store: UNAVAILABLE, heldMutation: true });
        await user.type(box(), 'Send the invoice');
        fireEvent.click(chip('Capture'));
        await waitFor(() => expect(screen.getByLabelText('Find a Panel to file on')).toBeDisabled());

        fireEvent.mouseDown(screen.getByLabelText('Find a Panel to file on'));
        fireEvent.click(screen.getByLabelText('Find a Panel to file on'));

        expect(screen.queryByRole('searchbox', { name: 'Find a Panel to file on' })).toBeNull();
        act(() => held.settle());
      });

      it('opens on a click that came without a pointer press, as an assistive technology makes it', async () => {
        await closedOnAFiledPanel();

        fireEvent.click(field());

        expect(await screen.findByRole('searchbox', { name: 'Find a Panel to file on' })).toBeVisible();
      });

      it('opens on a character entered into the closed field, as a phone keyboard enters it', async () => {
        await closedOnAFiledPanel();

        fireEvent.change(field(), { target: { value: 'r' } });

        expect(await screen.findByRole('searchbox', { name: 'Find a Panel to file on' })).toHaveValue('r');
      });

      it('leaves the Panels in the open list unavailable while Capture is busy', async () => {
        const user = await thePage({ store: UNAVAILABLE, heldMutation: true });
        await user.click(chip('Work'));
        await openList(user);
        await user.type(box(), 'Send the invoice');
        await openList(user);
        // Pressed without moving focus, so the list is still open when Capture goes busy.
        fireEvent.click(chip('Capture'));

        await waitFor(() => expect(within(list()!).getAllByRole('button')[0]).toHaveAttribute('aria-disabled', 'true'));
        act(() => held.settle());
      });
    });

    describe('Escape works as it did', () => {
      const whenEscapeReachesTheWindow = () => {
        const reached = vi.fn();
        document.addEventListener('keydown', reached);
        return { reached, stop: () => document.removeEventListener('keydown', reached) };
      };

      it('clears the typed text first, and does not close Capture', async () => {
        const user = await thePage();
        await user.click(chip('Work'));
        const search = await openList(user);
        await user.type(search, 're');
        const window = whenEscapeReachesTheWindow();
        try {
          await user.keyboard('{Escape}');

          expect(search).toHaveValue('');
          expect(window.reached).not.toHaveBeenCalled();
        } finally {
          window.stop();
        }
      });

      it('is left to Capture, which closes, where the search is empty', async () => {
        const user = await thePage();
        await user.click(chip('Work'));
        await openList(user);
        const window = whenEscapeReachesTheWindow();
        try {
          await user.keyboard('{Escape}');

          expect(window.reached).toHaveBeenCalledTimes(1);
        } finally {
          window.stop();
        }
      });
    });

    it('reopening the list reads no Workspace again, under Any workspace past the time a read is fresh', async () => {
      const user = await thePage();
      await openList(user);
      await waitFor(() => expect(held.snapshotReads.sort()).toEqual(['ws-home', 'ws-work']));
      const readsBefore = held.snapshotReads.length;
      vi.useFakeTimers({ toFake: ['Date'] });
      try {
        vi.setSystemTime(Date.now() + 16_000); // clock-ok: moved on from the real time, past the 15 s a read stays fresh
        await pickFrom(user, /Garden/);

        await openList(user);
        await user.keyboard('x');
        await user.click(box());
        await openList(user);

        expect(held.snapshotReads.length).toBe(readsBefore);
      } finally {
        vi.useRealTimers();
      }
    });
  });

  /**
   * An email picked in *Follow an email…* is a field of the note ("Mail follow-up: an email picked in Capture makes a second
   * Item", issue 2075). What the Item the capture makes then holds is the store's: apps/api/tests/integration/http/capture-follows-an-email.test.ts.
   */
  describe('Follow an email… is offered where a mailbox can be read, and its pick is a field of the note', () => {
    const WROTE = {
      sourceAccountId: 'src-gmail',
      connectorId: 'gmail',
      mailbox: 'anna@example.com',
      conversationId: 'thread-1',
      subject: 'Quote for the kitchen renovation',
      to: 'Marc Lambrecht',
      sentAt: '2026-10-08T09:15:00.000Z',
      link: 'https://mail.google.com/mail/?authuser=anna%40example.com#all/thread-1',
      excerpt: 'Attached is the quote.',
      byYou: true,
    };
    const RECEIVED = {
      ...WROTE,
      conversationId: 'thread-2',
      subject: 'Offer for the office lease',
      to: 'Sofie Maes',
      sentAt: '2026-10-06T14:40:00.000Z',
      link: 'https://mail.google.com/mail/?authuser=anna%40example.com#all/thread-2',
      excerpt: 'Our offer is attached.',
      byYou: false,
    };
    const entry = () => screen.queryByRole('button', { name: 'Follow an email…' });
    const picked = (subject: string) => screen.getByText((_, element) => element?.classList.contains('truncate') === true && element.textContent?.startsWith(`Follows: ${subject}`) === true);
    /** What a capture carries of the email it follows, as the command says it. */
    const followedAs = (email: typeof WROTE) => ({
      sourceAccountId: email.sourceAccountId,
      conversationId: email.conversationId,
      link: email.link,
      byYou: email.byYou,
      person: email.to,
      at: email.sentAt,
      excerpt: email.excerpt,
    });

    beforeEach(() => {
      vi.mocked(fetchEmails).mockReset();
      vi.mocked(sentEmailsAvailable).mockReset();
      vi.mocked(sentEmailsAvailable).mockResolvedValue(true);
      vi.mocked(fetchEmails).mockResolvedValue({ emails: [WROTE, RECEIVED], failing: [], mailboxes: [] });
      vi.mocked(emailFromItem).mockReset();
      vi.mocked(emailFromItem).mockResolvedValue(undefined);
    });
    afterEach(() => stand({ connecting: true, found: false, chosen: false }));

    /** Picks the row in the list the entry opens. */
    const pick = async (user: Awaited<ReturnType<typeof thePage>>, subject: string) => {
      await user.click(await screen.findByRole('button', { name: 'Follow an email…' }));
      await user.click(await screen.findByRole('button', { name: new RegExp(subject) }));
    };

    it('is not shown with no mailbox in the Workspace, and shown with one', async () => {
      vi.mocked(sentEmailsAvailable).mockResolvedValue(false);
      const without = await thePage();
      await settled();
      expect(entry()).toBeNull();
      expect(screen.queryByRole('button', { name: 'Write…' })).toBeNull();
      without.unmount();
      vi.mocked(sentEmailsAvailable).mockResolvedValue(true);

      await thePage();

      expect(await screen.findByRole('button', { name: 'Follow an email…' })).toBeEnabled();
      expect(screen.getByRole('button', { name: 'Write…' })).toBeEnabled();
      expect(screen.queryByRole('button', { name: 'Follow a sent email…' })).toBeNull();
      expect(vi.mocked(sentEmailsAvailable)).toHaveBeenLastCalledWith('ws-home');
    });

    it('is shown unavailable offline, saying it needs a connection', async () => {
      await thePage();
      await screen.findByRole('button', { name: 'Follow an email…' });

      act(() => stand({ connecting: false, found: true, chosen: false }));

      expect(screen.getByRole('button', { name: 'Follow an email…' })).toBeDisabled();
      expect(screen.getByRole('button', { name: 'Write…' })).toBeDisabled();
      expect(screen.getByText('Needs a connection.')).toBeVisible();
    });

    it('lists the emails received and sent in place of the note, and Cancel returns to the note as it was', async () => {
      const user = await thePage();
      await user.type(box(), 'Ask Ada');

      await user.click(await screen.findByRole('button', { name: 'Follow an email…' }));

      expect(await screen.findByRole('button', { name: /Quote for the kitchen renovation/ })).toHaveTextContent('You wrote to Marc Lambrecht');
      expect(screen.getByRole('button', { name: /Offer for the office lease/ })).toHaveTextContent('Sofie Maes wrote');
      expect(vi.mocked(fetchEmails)).toHaveBeenCalledWith('ws-home', undefined);
      expect(screen.queryByLabelText('What is on your mind?')).toBeNull();
      await user.click(screen.getByRole('button', { name: 'Cancel' }));
      expect(box()).toHaveValue('Ask Ada');
      expect(everythingAsked()).not.toContain('capture_item');
    });

    it('shows the pick as Follows: subject · person under the note, and sends nothing yet', async () => {
      const user = await thePage();
      await user.type(box(), 'Ask Ada');

      await pick(user, 'Quote for the kitchen renovation');

      expect(picked('Quote for the kitchen renovation · Marc Lambrecht')).toBeVisible();
      expect(box()).toHaveValue('Ask Ada');
      expect(entry()).toBeNull();
      await settled();
      expect(everythingAsked()).not.toContain('capture_item');
    });

    it('takes the email off with its ✕, sending nothing, and offers the entry again', async () => {
      const user = await thePage();
      await pick(user, 'Quote for the kitchen renovation');

      await user.click(screen.getByRole('button', { name: "Don't follow this email" }));

      expect(screen.queryByText(/^Follows:/)).toBeNull();
      expect(await screen.findByRole('button', { name: 'Follow an email…' })).toBeEnabled();
      await settled();
      expect(everythingAsked()).toEqual([]);
    });

    it('keeps the pick across an update reload, even with no note written yet', async () => {
      const user = await thePage();
      await pick(user, 'Quote for the kitchen renovation');

      keepCaptureForReload(sessionStorage);
      expect(peekKeptCapture(sessionStorage)).toMatchObject({ note: '', follows: { workspaceId: 'ws-home', email: { conversationId: 'thread-1', subject: 'Quote for the kitchen renovation' } } });
      sessionStorage.clear();
    });

    it('adds nothing where Add to this is pressed with an email picked and no words, and keeps the pick', async () => {
      const user = await thePage();
      await user.type(box(), 'Ring the plumber');
      await user.click(chip('Capture'));
      await captured();
      await user.click(await screen.findByRole('button', { name: 'Add to this' }));
      await pick(user, 'Quote for the kitchen renovation');

      await user.click(chip('Add to this Item'));

      await settled();
      expect(everythingAsked()).not.toContain('append_to_item');
      expect(picked('Quote for the kitchen renovation · Marc Lambrecht')).toBeVisible();
    });

    it('replaces the email with another pick: the last pick wins', async () => {
      const user = await thePage();
      await pick(user, 'Quote for the kitchen renovation');
      await user.click(screen.getByRole('button', { name: "Don't follow this email" }));

      await pick(user, 'Offer for the office lease');

      expect(picked('Offer for the office lease · Sofie Maes')).toBeVisible();
      expect(screen.queryByText(/Follows: Quote for the kitchen renovation/)).toBeNull();
    });

    it('carries the picked row’s addresses with the email the capture follows (issue 2169)', async () => {
      vi.mocked(fetchEmails).mockResolvedValue({ emails: [{ ...WROTE, addresses: ['marc@example.com'] }, RECEIVED], failing: [], mailboxes: [] });
      const user = await thePage();
      await user.type(box(), 'Ask Bart to start mowing in March');
      await pick(user, 'Quote for the kitchen renovation');

      await user.click(chip('Capture'));

      const sent = await captured();
      expect(sent.payload.follows).toEqual({ ...followedAs(WROTE), addresses: ['marc@example.com'] });
    });

    it('captures one note carrying the email, with what the strip chose and the Panels it is filed on', async () => {
      const user = await thePage();
      await user.click(chip('Work'));
      await user.click(await screen.findByRole('textbox', { name: 'Find a Panel to file on' }));
      await user.type(await screen.findByRole('searchbox', { name: 'Find a Panel to file on' }), 'Falcon');
      await user.click(await within(await screen.findByRole('list', { name: 'Panels to file on' })).findByRole('button', { name: 'FalconToday' }));
      await user.click(chip('Low priority'));
      await user.type(box(), 'Ask Bart to start mowing in March');
      await pick(user, 'Quote for the kitchen renovation');

      await user.click(chip('Capture'));

      const sent = await captured();
      expect(sent.payload).toMatchObject({
        message: 'Ask Bart to start mowing in March',
        workspaceId: 'ws-work',
        priority: 'low',
        panelIds: ['p-falcon'],
        follows: followedAs(WROTE),
      });
      // The subject is for the screen: the command carries what the store needs of the email.
      expect(sent.payload.follows).not.toHaveProperty('subject');
      await settled();
      expect(capturedCalls()).toHaveLength(1);
      // The box is empty and the field gone, as every other part of the note is.
      expect(box()).toHaveValue('');
      expect(screen.queryByText(/^Follows:/)).toBeNull();
      expect(captureLine()).toHaveTextContent('Captured “Ask Bart to start mowing in March” → Falcon');
    });

    it('captures an email with no note, titled by the email’s subject, as one received', async () => {
      const user = await thePage();
      await pick(user, 'Offer for the office lease');

      await user.click(chip('Capture'));

      const sent = await captured();
      expect(sent.payload).toMatchObject({ message: 'Offer for the office lease', follows: followedAs(RECEIVED) });
      expect(captureLine()).toHaveTextContent('Captured “Offer for the office lease” → Inbox');
    });

    it('captures nothing for an empty note with no email', async () => {
      const user = await thePage();
      await user.click(chip('Capture'));
      await settled();
      expect(everythingAsked()).toEqual([]);
    });

    it('keeps the capture on the device while offline, as an entry an older build leaves alone', async () => {
      const user = await thePage({ online: false });
      await user.type(box(), 'Plain note');
      await user.click(chip('Capture'));
      await user.type(box(), 'Ask Bart');
      await pick(user, 'Quote for the kitchen renovation');
      await user.click(chip('Capture'));

      await waitFor(() => expect(user.outbox.getShown()).toHaveLength(2));
      const [plain, withEmail] = user.outbox.getShown();
      // A version an older build does not read, which it leaves in the outbox rather than sending the note without the email.
      expect(plain!.v).toBe(1);
      expect(withEmail!.v).toBe(4);
      expect(withEmail!.follows).toMatchObject({ ...followedAs(WROTE), subject: 'Quote for the kitchen renovation' });
      expect(everythingAsked()).toEqual([]);
    });

    it('says why where the server refuses the capture, and Put back returns the note and the email', async () => {
      vi.mocked(sendCommand).mockRejectedValue(new CommandRefused(404, 'no connection src-gmail of this workspace'));
      const user = await thePage();
      await pick(user, 'Offer for the office lease');
      await user.click(chip('Capture'));

      expect(await screen.findByText('1 not sent')).toBeVisible();
      expect(screen.getByText('no connection src-gmail of this workspace')).toBeVisible();
      await user.click(screen.getByRole('button', { name: 'Put back' }));

      // An empty note comes back empty: its title was the subject, which the email brings with it.
      expect(box()).toHaveValue('');
      expect(picked('Offer for the office lease · Sofie Maes')).toBeVisible();
    });

    it('Undo dismisses the Item and puts the note and the email back', async () => {
      const user = await thePage();
      await user.type(box(), 'Ask Bart');
      await pick(user, 'Quote for the kitchen renovation');
      await user.click(chip('Capture'));
      const sent = await captured();
      await settled();

      await user.click(undoButton());

      await waitFor(() =>
        expect(vi.mocked(sendCommand)).toHaveBeenCalledWith(
          'set_dismissed',
          expect.objectContaining({ itemId: (sent.payload as { itemId: string }).itemId, dismissed: true }),
        ),
      );
      await waitFor(() => expect(box()).toHaveValue('Ask Bart'));
      expect(picked('Quote for the kitchen renovation · Marc Lambrecht')).toBeVisible();
    });

    it('drops the pick where another Workspace is chosen, a mailbox being one Workspace’s', async () => {
      const user = await thePage();
      await pick(user, 'Quote for the kitchen renovation');

      await user.click(chip('Work'));

      expect(screen.queryByText(/^Follows:/)).toBeNull();
    });
  });

  /**
   * Capture's *Write…* ("Mail follow-up: an email picked in Capture makes a second Item", issue 2075): the note is made an Item at
   * once, then the draft is started on it by today's draft path (apps/web/tests/unit/emailDraft.test.ts). That the sent subject titles
   * an Item made on an empty note is apps/api/tests/integration/http/capture-follows-an-email.test.ts.
   */
  describe('Write… captures the note and starts the email on the Item it made', () => {
    const MAILBOXES = [
      { sourceAccountId: 'src-gmail', connectorId: 'gmail', name: 'anna@example.com' },
      { sourceAccountId: 'src-outlook', connectorId: 'outlook', name: 'anna@work.example' },
    ];
    const tab = { close: vi.fn() };

    beforeEach(() => {
      vi.mocked(sentEmailsAvailable).mockReset();
      vi.mocked(sentEmailsAvailable).mockResolvedValue(true);
      vi.mocked(emailFromItem).mockReset();
      vi.mocked(emailFromItem).mockResolvedValue(undefined);
      vi.mocked(aTab).mockReset();
      vi.mocked(aTab).mockReturnValue(tab as unknown as Window);
      tab.close.mockReset();
    });
    afterEach(() => stand({ connecting: true, found: false, chosen: false }));

    const writeFrom = async (mailboxes: unknown[] = MAILBOXES) => {
      const user = await thePage();
      held.snapshots['ws-home'] = { ...HOME_SNAPSHOT, mailboxes };
      return user;
    };

    it('captures the typed note, then starts the email on that Item from the mailbox last written from', async () => {
      const user = await writeFrom();
      localStorage.setItem('cockpit.lastMailbox', JSON.stringify({ 'ws-home': 'src-outlook' }));
      await user.type(box(), 'Ask Bart to start mowing in March');
      await user.click(chip('Low priority'));

      await user.click(await screen.findByRole('button', { name: 'Write…' }));

      await waitFor(() => expect(vi.mocked(emailFromItem)).toHaveBeenCalledTimes(1));
      const [, ask] = vi.mocked(emailFromItem).mock.calls[0]!;
      const made = (await captured()).payload as { itemId: string };
      expect(made).toMatchObject({ message: 'Ask Bart to start mowing in March', priority: 'low' });
      expect(made).not.toHaveProperty('follows');
      expect(made).not.toHaveProperty('title');
      expect(ask).toMatchObject({
        workspaceId: 'ws-home',
        itemId: made.itemId,
        label: 'Ask Bart to start mowing in March',
        madeForIt: false,
        tab,
      });
      expect(ask.mailbox.sourceAccountId).toBe('src-outlook');
      expect(box()).toHaveValue('');
      expect(captureLine()).toHaveTextContent('Captured “Ask Bart to start mowing in March” → Inbox');
    });

    it('titles an empty note New email, kept until the sent subject replaces it', async () => {
      const user = await writeFrom();

      await user.click(await screen.findByRole('button', { name: 'Write…' }));

      await waitFor(() => expect(vi.mocked(emailFromItem)).toHaveBeenCalledTimes(1));
      expect((await captured()).payload).toMatchObject({ message: 'New email', title: 'New email', titleKept: true });
      expect(vi.mocked(emailFromItem).mock.calls[0]![1]).toMatchObject({ label: 'New email', madeForIt: true });
    });

    it('makes no second Item for a second press while the first email is still being made', async () => {
      const user = await writeFrom();
      vi.mocked(emailFromItem).mockReturnValue(new Promise(() => {}));
      await user.click(await screen.findByRole('button', { name: 'Write…' }));
      await waitFor(() => expect(vi.mocked(emailFromItem)).toHaveBeenCalledTimes(1));

      await user.click(screen.getByRole('button', { name: 'Write…' }));
      await settled();

      expect(capturedCalls()).toHaveLength(1);
      expect(vi.mocked(emailFromItem)).toHaveBeenCalledTimes(1);
    });

    it('opens its tab at the press, before anything is asked of the server', async () => {
      const user = await writeFrom();
      await user.click(await screen.findByRole('button', { name: 'Write…' }));
      expect(vi.mocked(aTab)).toHaveBeenCalledTimes(1);
      await waitFor(() => expect(vi.mocked(emailFromItem)).toHaveBeenCalled());
    });

    it('is not offered beside a picked email, which the draft would replace', async () => {
      vi.mocked(fetchEmails).mockResolvedValue({
        emails: [{ sourceAccountId: 'src-gmail', connectorId: 'gmail', mailbox: 'a', conversationId: 't', subject: 'Lawn', to: 'Marc', sentAt: '2026-10-08T09:15:00.000Z', link: 'https://mail.example/t', excerpt: '', byYou: true }],
        failing: [],
        mailboxes: [],
      });
      const user = await writeFrom();
      await user.click(await screen.findByRole('button', { name: 'Follow an email…' }));
      await user.click(await screen.findByRole('button', { name: /Lawn/ }));

      expect(screen.getByRole('button', { name: 'Write…' })).toBeDisabled();
    });

    it('closes the tab and captures nothing where the Workspace has no mailbox to write from', async () => {
      const user = await writeFrom([]);
      await user.type(box(), 'Ask Bart');

      await user.click(await screen.findByRole('button', { name: 'Write…' }));

      expect(await screen.findByText('No mailbox is connected to write from.')).toBeVisible();
      expect(tab.close).toHaveBeenCalled();
      expect(everythingAsked()).not.toContain('capture_item');
      expect(box()).toHaveValue('Ask Bart');
    });

    it('closes the tab and puts the note back where the capture is refused', async () => {
      const user = await writeFrom();
      held.refuses = new CommandRefused(404, 'workspace ws-home not found');
      await user.type(box(), 'Ask Bart');

      await user.click(await screen.findByRole('button', { name: 'Write…' }));

      expect(await screen.findByText('workspace ws-home not found')).toBeVisible();
      expect(tab.close).toHaveBeenCalled();
      expect(box()).toHaveValue('Ask Bart');
      expect(vi.mocked(emailFromItem)).not.toHaveBeenCalled();
    });
  });

  /**
   * Dictation records and Whisper transcribes ("Dictate in Write with Whisper",
   * issue 1041). The recorder and the transcription are the two things replaced:
   * what is proved here is the view's own states, where the words land, and what
   * Capture does while they are on their way. That the Worker really turns a
   * recording into words is tests/integration/http/dictation.test.ts and the
   * contract tier; that a browser really records is the walk in
   * tests/e2e/capture.test.ts.
   */
  describe('dictation is offered only where the browser can record and the page has a transcriber', () => {
    afterEach(() => vi.useRealTimers());

    it.each([
      { situation: 'the browser records and the page has a transcriber', recorder: true, transcriber: true, drawn: true },
      { situation: 'the browser cannot record', recorder: false, transcriber: true, drawn: false },
      { situation: 'the page is told there is no transcriber', recorder: true, transcriber: false, drawn: false },
    ])('draws the mic only when $situation', async ({ recorder, transcriber, drawn }) => {
      await thePage({
        dictating: { record: recorder ? aRecorder().record : null, transcriber },
      });

      expect(screen.queryByRole('button', { name: 'Dictate' }) !== null).toBe(drawn);
      // The EN/NL tag sits with the mic: drawn where it is, and not where it is not.
      expect(screen.queryByRole('button', { name: 'Dictation language: Dutch' }) !== null).toBe(drawn);
      // The strip is otherwise as it was.
      expect(chip('Normal priority')).toBeInTheDocument();
      expect(chip('Pick a due date')).toBeInTheDocument();
    });
  });

  const dictate = () => {
    const recorder = aRecorder();
    const transcriber = aTranscriber();
    return {
      recorder,
      transcriber,
      dictating: { record: recorder.record, transcribe: transcriber.transcribe, transcriber: true },
    };
  };

  describe('tapping the mic records, tapping it again transcribes, and the words land at the end of the note', () => {
    afterEach(() => vi.useRealTimers());

    it('pulses with a running timer while recording, then says it is transcribing until the words are in', async () => {
      const { dictating, transcriber } = dictate();
      await thePage({ dictating });
      vi.useFakeTimers({ toFake: ['setInterval', 'clearInterval', 'setTimeout', 'clearTimeout', 'Date'] });

      fireEvent.click(mic());
      await act(async () => {
        await vi.advanceTimersByTimeAsync(0);
      });
      expect(mic()).toHaveAttribute('aria-pressed', 'true');
      expect(screen.getByText('Listening · 0:00')).toBeInTheDocument();
      await act(async () => {
        await vi.advanceTimersByTimeAsync(3000);
      });
      expect(screen.getByText('Listening · 0:03')).toBeInTheDocument();

      fireEvent.click(mic());
      await act(async () => {
        await vi.advanceTimersByTimeAsync(0);
      });
      expect(screen.getByText('Transcribing…')).toBeInTheDocument();
      expect(mic()).toHaveAttribute('aria-pressed', 'false');
      expect(mic()).toBeDisabled();
      expect(screen.queryByText(/^Listening/)).toBeNull();

      await transcriber.answers('buy oat milk');
      expect(box()).toHaveValue('buy oat milk');
      expect(screen.queryByText('Transcribing…')).toBeNull();
      expect(mic()).toBeEnabled();
    });

    it('is not recording until the microphone has been given, and a tap meanwhile lets it go', async () => {
      const { dictating, recorder, transcriber } = dictate();
      recorder.holdsTheNextAsk();
      const user = await thePage({ dictating });

      await user.click(mic());
      expect(mic()).toHaveAttribute('aria-pressed', 'false');
      await user.click(mic());
      await recorder.allows();

      expect(recorder.current().cancelled).toBe(true);
      expect(mic()).toHaveAttribute('aria-pressed', 'false');
      expect(transcriber.sent()).toBe(0);
      expect(await screen.findByText(DICTATION_NOTHING_RECORDED)).toBeInTheDocument();
    });

    it.each([
      { situation: 'an empty note', typed: '', said: 'buy oat milk', expected: 'buy oat milk' },
      { situation: 'typed text, after a space', typed: 'Remember to', said: 'buy oat milk', expected: 'Remember to buy oat milk' },
      { situation: 'a note that already ends in a space, with no second one', typed: 'Remember to ', said: 'buy oat milk', expected: 'Remember to buy oat milk' },
      { situation: 'a note ending in a new line', typed: 'Shopping:\n', said: 'buy oat milk', expected: 'Shopping:\nbuy oat milk' },
    ])('adds the words to $situation', async ({ typed, said, expected }) => {
      const { dictating, transcriber } = dictate();
      const user = await thePage({ dictating });
      if (typed) fireEvent.change(box(), { target: { value: typed } });
      await user.click(mic());
      await user.click(mic());

      await transcriber.answers(said);

      expect(box()).toHaveValue(expected);
    });

    it('keeps what is typed while the words are on their way, and puts the words after it', async () => {
      const { dictating, transcriber } = dictate();
      const user = await thePage({ dictating });
      await user.click(mic());
      await user.click(mic());

      await user.type(box(), 'Remember to');
      await transcriber.answers('buy oat milk');

      expect(box()).toHaveValue('Remember to buy oat milk');
    });

    it('adds nothing, and says nothing is wrong, when there was no speech to write down', async () => {
      const { dictating, transcriber } = dictate();
      const user = await thePage({ dictating });
      await user.type(box(), 'Remember');
      await user.click(mic());
      await user.click(mic());

      await transcriber.answers('');

      expect(box()).toHaveValue('Remember');
      expect(screen.queryByRole('alert')).toBeNull();
    });

    it('leaves the words editable, and captures the note as edited', async () => {
      const { dictating, transcriber } = dictate();
      const user = await thePage({ dictating });
      await user.click(mic());
      await user.click(mic());
      await transcriber.answers('send the invoice to Ada');

      await user.clear(box());
      await user.type(box(), 'Send the invoice to Bea');
      await user.click(chip('Capture'));

      expect((await captured()).payload.message).toBe('Send the invoice to Bea');
    });

    it('captures nothing when it is dictated and the form is closed without pressing Capture', async () => {
      const { dictating, transcriber } = dictate();
      const user = await thePage({ dictating });
      await user.click(mic());
      await user.click(mic());
      await transcriber.answers('this is never captured');

      user.unmount();
      await settled();

      expect(everythingAsked()).not.toContain('capture_item');
    });

    it('lets go of the microphone when the form is closed while recording', async () => {
      const { dictating, recorder, transcriber } = dictate();
      const user = await thePage({ dictating });
      await user.click(mic());

      user.unmount();

      expect(recorder.current().cancelled).toBe(true);
      expect(transcriber.sent()).toBe(0);
    });

    it('stops itself at the limit, transcribes what was said, and says it stopped there', async () => {
      const { dictating, recorder, transcriber } = dictate();
      await thePage({ dictating });
      vi.useFakeTimers({ toFake: ['setInterval', 'clearInterval', 'setTimeout', 'clearTimeout', 'Date'] });
      fireEvent.click(mic());
      await act(async () => {
        await vi.advanceTimersByTimeAsync(0);
      });

      await act(async () => {
        await vi.advanceTimersByTimeAsync(5 * 60 * 1000);
      });

      expect(recorder.current().stopped).toBe(true);
      expect(screen.getByText('Transcribing…')).toBeInTheDocument();
      await transcriber.answers('a long ramble');
      expect(box()).toHaveValue('a long ramble');
      expect(screen.getByRole('status')).toHaveTextContent(DICTATION_STOPPED_AT_THE_LIMIT);
      expect(transcriber.sent()).toBe(1);
    });
  });

  describe('a dictation that cannot finish says why in one line under the strip, and the mic goes back to off', () => {
    it.each([
      { situation: 'the microphone is blocked', refuses: 'NotAllowedError', line: DICTATION_BLOCKED },
      { situation: 'there is no microphone', refuses: 'NotFoundError', line: DICTATION_NO_MICROPHONE },
    ])('says so when $situation', async ({ refuses, line }) => {
      const { dictating, recorder } = dictate();
      recorder.refusesWith(refuses);
      const user = await thePage({ dictating });

      await user.click(mic());

      expect(await screen.findByRole('alert')).toHaveTextContent(line);
      expect(mic()).toHaveAttribute('aria-pressed', 'false');
    });

    it.each([
      { situation: 'the recording is kept to retry', recordingStore: undefined, line: DICTATION_KEPT_TO_RETRY },
      {
        situation: 'the device cannot keep it, so it has to be said again',
        recordingStore: RECORDINGS_UNAVAILABLE,
        line: DICTATION_COULD_NOT_TRANSCRIBE,
      },
    ])('says it could not transcribe, and keeps the note, when $situation', async ({ recordingStore, line }) => {
      const { dictating, transcriber } = dictate();
      const user = await thePage({ dictating, ...(recordingStore ? { recordingStore } : {}) });
      await user.type(box(), 'Remember');
      await user.click(mic());
      await user.click(mic());

      await transcriber.fails();

      expect(screen.getByRole('alert')).toHaveTextContent(line);
      expect(mic()).toHaveAttribute('aria-pressed', 'false');
      expect(mic()).toBeEnabled();
      expect(box()).toHaveValue('Remember');
    });

    it('says too many were sent in a minute when the account is held to its limit, and keeps the note', async () => {
      const { dictating, transcriber } = dictate();
      const user = await thePage({ dictating });
      await user.type(box(), 'Remember');
      await user.click(mic());
      await user.click(mic());

      await transcriber.isTurnedAway();

      expect(screen.getByRole('alert')).toHaveTextContent(DICTATION_TOO_MANY);
      expect(box()).toHaveValue('Remember');
    });

    it('clears the line once the next recording starts', async () => {
      const { dictating, transcriber } = dictate();
      const user = await thePage({ dictating });
      await user.click(mic());
      await user.click(mic());
      await transcriber.fails();
      expect(screen.getByRole('alert')).toBeInTheDocument();

      await user.click(mic());

      expect(screen.queryByRole('alert')).toBeNull();
    });
  });

  describe('Capture pressed mid-dictation waits for the words still on their way and captures them', () => {
    it.each([
      { situation: 'recording', transcribing: false },
      { situation: 'transcribing', transcribing: true },
    ])('ends with the words when it is pressed while $situation', async ({ transcribing }) => {
      const { dictating, recorder, transcriber } = dictate();
      const user = await thePage({ dictating });
      await user.type(box(), 'Remember to');
      await user.click(mic());
      if (transcribing) await user.click(mic());

      await user.click(chip('Capture'));
      // Nothing is sent before the words are in: they are what is being waited on.
      await settled();
      expect(everythingAsked()).not.toContain('capture_item');
      expect(recorder.current().stopped).toBe(true);

      await transcriber.answers('buy oat milk');

      expect((await captured()).payload.message).toBe('Remember to buy oat milk');
      expect(transcriber.sent()).toBe(1);
      expect(mic()).toHaveAttribute('aria-pressed', 'false');
    });

    it('captures once however often it is pressed while waiting', async () => {
      const { dictating, transcriber } = dictate();
      const user = await thePage({ dictating });
      await user.click(mic());

      await user.click(chip('Capture'));
      await user.click(chip('Capture'));
      await transcriber.answers('buy oat milk');
      await settled();

      expect(capturedCalls()).toHaveLength(1);
    });

    it('captures nothing when the words could not be had, and says why, keeping what is in the note', async () => {
      const { dictating, transcriber } = dictate();
      const user = await thePage({ dictating });
      await user.type(box(), 'Remember to');
      await user.click(mic());
      await user.click(chip('Capture'));

      await transcriber.fails();
      await settled();

      expect(everythingAsked()).not.toContain('capture_item');
      expect(screen.getByRole('alert')).toHaveTextContent(DICTATION_KEPT_TO_RETRY);
      expect(box()).toHaveValue('Remember to');
    });
  });

  /**
   * "Keep a recording Write could not transcribe, with Retry" (issue 1044). The
   * recordings are kept in the fake IndexedDB the outbox uses, by the real
   * keeper (`keptRecordings.tsx`); a reload is the form drawn again over it.
   */
  const waitingRows = () =>
    screen.queryByRole('group', { name: 'Not yet transcribed' })?.querySelectorAll(':scope > div') ?? [];
  const retries = () => screen.queryAllByRole('button', { name: 'Retry' });
  const keptOnTheDevice = async () => (await browserRecordingStore().all()).length;
  function aKeptRecording(
    seconds: number,
    recordedAt: string,
    owner = 'user-michael',
    language?: DictationLanguage,
  ): KeptRecording {
    return {
      ...(language ? { language } : {}),
      v: 1,
      id: `recording-${recordedAt}`,
      owner,
      recordedAt,
      seconds,
      type: 'audio/webm',
      bytes: new TextEncoder().encode('audio').buffer as ArrayBuffer,
    };
  }
  /** Dictated, stopped, and its words did not come back. */
  const dictatedAndFailed = async () => {
    const { dictating, transcriber } = dictate();
    const user = await thePage({ dictating });
    await user.click(mic());
    await user.click(mic());
    await transcriber.fails();
    return { user, dictating, transcriber };
  };

  describe('a recording that could not be transcribed waits on the device with Retry', () => {
    it('says so, offers Retry, and keeps the recording when the transcription fails', async () => {
      const { dictating, transcriber } = dictate();
      const user = await thePage({ dictating });
      await user.click(mic());
      await user.click(mic());
      await waitFor(() => expect(transcriber.sent()).toBe(1));
      // Kept before it was sent, and not offered while it is still on its way.
      expect(await keptOnTheDevice()).toBe(1);
      await settled();
      expect(retries()).toHaveLength(0);

      await transcriber.fails();

      expect(screen.getByRole('alert')).toHaveTextContent(DICTATION_KEPT_TO_RETRY);
      expect(await screen.findByRole('button', { name: 'Retry' })).toBeEnabled();
      expect(await keptOnTheDevice()).toBe(1);
    });

    it('offers Retry for it once Capture is opened again', async () => {
      const { user } = await dictatedAndFailed();

      await reloaded(user);

      expect(await screen.findByRole('button', { name: 'Retry' })).toBeEnabled();
    });

    it('offers no Retry with nothing waiting', async () => {
      await thePage({ dictating: dictate().dictating });
      await settled();

      expect(retries()).toHaveLength(0);
      expect(screen.queryByRole('group', { name: 'Not yet transcribed' })).toBeNull();
    });

    it('offers each of three waiting, oldest first', async () => {
      await thePage({
        dictating: dictate().dictating,
        waitingRecordings: [
          aKeptRecording(30, '2026-10-12T09:00:00.000Z'),
          aKeptRecording(10, '2026-10-12T07:00:00.000Z'),
          aKeptRecording(20, '2026-10-12T08:00:00.000Z'),
        ],
      });

      await waitFor(() => expect(retries()).toHaveLength(3));
      expect([...waitingRows()].map((row) => row.textContent)).toEqual([
        expect.stringContaining('0:10'),
        expect.stringContaining('0:20'),
        expect.stringContaining('0:30'),
      ]);
    });
  });

  describe('the EN/NL tag next to the mic forces a language on this device: nothing at first, a tap selects, the same tap clears', () => {
    const tag = (name: 'English' | 'Dutch') => screen.getByRole('button', { name: `Dictation language: ${name}` });
    const lit = () =>
      (['English', 'Dutch'] as const).filter((name) => tag(name).getAttribute('aria-pressed') === 'true');

    it('shows neither selected on a device that never touched it, and no Auto', async () => {
      await thePage({ dictating: dictate().dictating });

      expect(lit()).toEqual([]);
      expect(screen.queryByText(/auto/i)).toBeNull();
    });

    it.each([
      { situation: 'NL tapped', taps: ['Dutch'], shows: ['Dutch'] },
      { situation: 'NL tapped again', taps: ['Dutch', 'Dutch'], shows: [] },
      { situation: 'NL selected, EN tapped', taps: ['Dutch', 'English'], shows: ['English'] },
    ] as const)('shows $shows when $situation', async ({ taps, shows }) => {
      const user = await thePage({ dictating: dictate().dictating });

      for (const name of taps) await user.click(tag(name));

      expect(lit()).toEqual(shows);
    });

    it('disables both while recording, and enables them again once the words are in', async () => {
      const { dictating, transcriber } = dictate();
      const user = await thePage({ dictating });

      await user.click(mic());
      expect(tag('English')).toBeDisabled();
      expect(tag('Dutch')).toBeDisabled();

      await user.click(mic());
      await transcriber.answers('buy oat milk');
      expect(tag('English')).toBeEnabled();
      expect(tag('Dutch')).toBeEnabled();
    });

    it('remembers NL on this device, and shows it selected when the page is drawn again', async () => {
      const user = await thePage({ dictating: dictate().dictating });
      await user.click(tag('Dutch'));
      const stored = localStorage.getItem(DICTATION_LANGUAGE_KEY);

      await reloaded(user, {
        dictating: dictate().dictating,
        beforeDrawing: async () => {
          if (stored) localStorage.setItem(DICTATION_LANGUAGE_KEY, stored);
        },
      });

      expect(stored).toBe('nl');
      expect(lit()).toEqual(['Dutch']);
    });

    it.each([
      { situation: 'the old stored choice says English', old: 'en' },
      { situation: 'the old stored choice says Dutch', old: 'nl' },
    ])('starts with neither selected when $situation', async ({ old }) => {
      await thePage({
        dictating: dictate().dictating,
        beforeDrawing: async () => localStorage.setItem('cockpit.dictation-language', old),
      });

      expect(lit()).toEqual([]);
    });
  });

  describe('a recording is transcribed in the language it was recorded under, whatever the tag says by the time it is sent', () => {
    const tag = (name: 'English' | 'Dutch') => screen.getByRole('button', { name: `Dictation language: ${name}` });

    it.each([
      { situation: 'Write, NL selected, mic stopped', taps: ['Dutch'], sentWith: 'nl' },
      { situation: 'Write, EN selected, mic stopped', taps: ['English'], sentWith: 'en' },
      { situation: 'Write, nothing selected, mic stopped', taps: [], sentWith: undefined },
    ] as const)('$situation: sent with $sentWith', async ({ taps, sentWith }) => {
      const { dictating, transcriber } = dictate();
      const user = await thePage({ dictating });
      for (const name of taps) await user.click(tag(name));

      await user.click(mic());
      await user.click(mic());
      await transcriber.answers('words');

      expect(transcriber.languages()).toEqual([sentWith]);
    });

    it('sends a recording kept after a failure in the language it was recorded under, when Retry is pressed with the tag cleared', async () => {
      const { dictating, transcriber } = dictate();
      const user = await thePage({ dictating });
      await user.click(tag('Dutch'));
      await user.click(mic());
      await user.click(mic());
      await transcriber.fails();
      await user.click(tag('Dutch'));
      expect(tag('Dutch')).toHaveAttribute('aria-pressed', 'false');

      await user.click(await screen.findByRole('button', { name: 'Retry' }));
      await transcriber.answers('words');

      expect(transcriber.languages()).toEqual(['nl', 'nl']);
    });

    it('sends a recording kept before the tag existed with no language, whatever the tag says', async () => {
      const { dictating, transcriber } = dictate();
      const user = await thePage({
        dictating,
        waitingRecordings: [aKeptRecording(12, '2026-10-12T09:00:00.000Z')],
      });
      await user.click(tag('Dutch'));

      await user.click(await screen.findByRole('button', { name: 'Retry' }));
      await transcriber.answers('words');

      expect(transcriber.languages()).toEqual([undefined]);
    });
  });

  describe('a waiting recording is deleted only once its words are in the note', () => {
    it('puts the words in the note and deletes the recording when Retry succeeds', async () => {
      const { user, transcriber } = await dictatedAndFailed();
      await user.type(box(), 'Remember to');

      await user.click(await screen.findByRole('button', { name: 'Retry' }));
      expect(transcriber.sent()).toBe(2);
      await transcriber.answers('buy oat milk');

      expect(box()).toHaveValue('Remember to buy oat milk');
      await waitFor(() => expect(retries()).toHaveLength(0));
      expect(await keptOnTheDevice()).toBe(0);
      expect(screen.queryByRole('alert')).toBeNull();
    });

    it('keeps it and still offers Retry when Retry fails again, saying so', async () => {
      const { user, transcriber } = await dictatedAndFailed();
      await user.click(await screen.findByRole('button', { name: 'Retry' }));
      expect(screen.queryByRole('alert')).toBeNull();

      await transcriber.fails();

      expect(screen.getByRole('alert')).toHaveTextContent(DICTATION_KEPT_TO_RETRY);
      expect(await screen.findByRole('button', { name: 'Retry' })).toBeEnabled();
      expect(await keptOnTheDevice()).toBe(1);
    });

    it.each([
      { situation: 'while it is first being transcribed', retried: false },
      { situation: 'while it is being retried', retried: true },
    ])('keeps it when the form is closed $situation and the words arrive after', async ({ retried }) => {
      const { dictating, transcriber } = dictate();
      const user = await thePage({ dictating });
      await user.click(mic());
      await user.click(mic());
      if (retried) {
        await transcriber.fails();
        await user.click(await screen.findByRole('button', { name: 'Retry' }));
      } else {
        await waitFor(() => expect(transcriber.sent()).toBe(1));
      }

      user.unmount();
      await transcriber.answers('buy oat milk');
      await settled();

      expect(await keptOnTheDevice()).toBe(1);
      // And it is there to retry, in Write again or on the next visit.
      await thePage({ dictating: dictate().dictating });
      expect(await screen.findByRole('button', { name: 'Retry' })).toBeEnabled();
    });

    it('lands the words once when it is retried in two tabs, the second finding it gone', async () => {
      held.workspaces = [WORK, HOME];
      localStorage.setItem('cockpit.last-visited.workspace', 'ws-home');
      const recording = aKeptRecording(12, '2026-10-12T07:00:00.000Z');
      const store = browserRecordingStore();
      await store.put(recording);
      // One lock across both, as Web Locks is across a browser's tabs.
      const lock = inTabLock();
      const tab = (name: string) => {
        const transcriber = aTranscriber();
        const kept = new KeptRecordings({ store: browserRecordingStore(), lock });
        kept.signedInAs('user-michael');
        const outbox = new CaptureOutbox({ store: browserOutboxStore(), sender: serverSender, lock: inTabLock(), online: () => true });
        everyOutbox.push(outbox);
        outbox.signedInAs('user-michael');
        const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
        const tree = (
          <section aria-label={name}>
            <QueryClientProvider client={client}>
              <OutboxProvider value={outbox}>
                <KeptRecordingsProvider value={kept}>
                  <CaptureNote
                    startsIn={null}
                    dictating={{ record: aRecorder().record, transcribe: transcriber.transcribe, transcriber: true }}
                  />
                </KeptRecordingsProvider>
              </OutboxProvider>
            </QueryClientProvider>
          </section>
        );
        return { transcriber, tree, kept };
      };
      const first = tab('first tab');
      const second = tab('second tab');
      render(
        <>
          {first.tree}
          {second.tree}
        </>,
      );
      const inTab = (name: string) => within(screen.getByRole('region', { name }));
      const user = userEvent.setup();
      await waitFor(() => expect(retries()).toHaveLength(2));

      await user.click(inTab('first tab').getByRole('button', { name: 'Retry' }));
      await user.click(inTab('second tab').getByRole('button', { name: 'Retry' }));
      await first.transcriber.answers('buy oat milk');
      await second.transcriber.answers('buy oat milk');
      await settled();

      // Both asked, which costs a call; the words are in one note only.
      expect(first.transcriber.sent() + second.transcriber.sent()).toBe(2);
      expect(inTab('first tab').getByLabelText('What is on your mind?')).toHaveValue('buy oat milk');
      expect(inTab('second tab').getByLabelText('What is on your mind?')).toHaveValue('');
      expect(await keptOnTheDevice()).toBe(0);
      await first.kept.refresh();
      await second.kept.refresh();
      await waitFor(() => expect(retries()).toHaveLength(0));
    });
  });

  describe('a waiting recording belongs to whoever recorded it', () => {
    it.each([
      { situation: 'another person signs in on the device', signedInAs: 'user-bob', offered: false },
      { situation: 'the person who recorded it signs back in', signedInAs: 'user-michael', offered: true },
    ])('is offered only to them: $situation', async ({ signedInAs, offered }) => {
      await thePage({
        dictating: dictate().dictating,
        waitingRecordings: [aKeptRecording(12, '2026-10-12T07:00:00.000Z', 'user-michael')],
        signedInAs,
      });
      await settled();

      expect(retries()).toHaveLength(offered ? 1 : 0);
      // Kept either way: nobody else's sign-in deletes it.
      expect(await keptOnTheDevice()).toBe(1);
    });
  });

  describe('a recording under a second is neither kept nor sent, and says so', () => {
    it.each([
      { situation: 'the mic is tapped off 0.4 seconds in', lasts: 400, sound: true },
      { situation: 'the recorder answers no sound after two seconds', lasts: 2000, sound: false },
    ])('when $situation', async ({ lasts, sound }) => {
      const { dictating, recorder, transcriber } = dictate();
      recorder.lasts(lasts);
      if (!sound) recorder.recordsNoSound();
      const user = await thePage({ dictating });

      await user.click(mic());
      await user.click(mic());

      expect(await screen.findByRole('status')).toHaveTextContent(DICTATION_NOTHING_RECORDED);
      expect(DICTATION_NOTHING_RECORDED).toBe('Nothing was recorded.');
      expect(transcriber.sent()).toBe(0);
      expect(await keptOnTheDevice()).toBe(0);
      expect(retries()).toHaveLength(0);
      expect(mic()).toBeEnabled();
    });

    it('clears the line, and starts recording, on the next tap', async () => {
      const { dictating, recorder } = dictate();
      recorder.lasts(400);
      const user = await thePage({ dictating });
      await user.click(mic());
      await user.click(mic());
      await screen.findByText(DICTATION_NOTHING_RECORDED);

      await user.click(mic());

      expect(screen.queryByText(DICTATION_NOTHING_RECORDED)).toBeNull();
      expect(mic()).toHaveAttribute('aria-pressed', 'true');
    });

    it('sends nothing and keeps nothing when the page is hidden 0.3 seconds in', async () => {
      const { dictating, recorder, transcriber } = dictate();
      recorder.lasts(300);
      const user = await thePage({ dictating });
      await user.click(mic());
      try {
        Object.defineProperty(document, 'visibilityState', { value: 'hidden', configurable: true });
        await act(async () => document.dispatchEvent(new Event('visibilitychange')));

        expect(await screen.findByText(DICTATION_NOTHING_RECORDED)).toBeInTheDocument();
        expect(transcriber.sent()).toBe(0);
        expect(await keptOnTheDevice()).toBe(0);
      } finally {
        Reflect.deleteProperty(document, 'visibilityState');
      }
    });

    it('sends and transcribes a recording of exactly one second', async () => {
      const { dictating, recorder, transcriber } = dictate();
      recorder.lasts(1000);
      const user = await thePage({ dictating });
      await user.click(mic());
      await user.click(mic());

      await transcriber.answers('buy oat milk');

      expect(box()).toHaveValue('buy oat milk');
      expect(screen.queryByText(DICTATION_NOTHING_RECORDED)).toBeNull();
    });
  });

  describe('a waiting recording the Worker refuses as empty is deleted, and says so', () => {
    it('on Retry', async () => {
      const { user, transcriber } = await dictatedAndFailed();

      await user.click(await screen.findByRole('button', { name: 'Retry' }));
      await transcriber.isRefusedAsEmpty();

      expect(await screen.findByText(DICTATION_RECORDING_EMPTY)).toBeInTheDocument();
      expect(DICTATION_RECORDING_EMPTY).toBe('That recording was empty.');
      await waitFor(() => expect(retries()).toHaveLength(0));
      expect(await keptOnTheDevice()).toBe(0);
    });

    it('on a first attempt, never offering it for Retry', async () => {
      const { dictating, transcriber } = dictate();
      const user = await thePage({ dictating });
      await user.click(mic());
      await user.click(mic());

      await transcriber.isRefusedAsEmpty();

      expect(await screen.findByText(DICTATION_RECORDING_EMPTY)).toBeInTheDocument();
      expect(screen.queryByRole('alert')).toBeNull();
      expect(retries()).toHaveLength(0);
      expect(await keptOnTheDevice()).toBe(0);
    });

    it('on Retry of one under a second kept before, without sending it', async () => {
      const { dictating, transcriber } = dictate();
      const user = await thePage({ dictating, waitingRecordings: [aKeptRecording(0, '2026-10-12T09:00:00.000Z')] });

      await user.click(await screen.findByRole('button', { name: 'Retry' }));

      expect(await screen.findByText(DICTATION_RECORDING_EMPTY)).toBeInTheDocument();
      await waitFor(() => expect(retries()).toHaveLength(0));
      expect(await keptOnTheDevice()).toBe(0);
      expect(transcriber.sent()).toBe(0);
    });

    it('still says it was empty, throwing nothing, when storage will not delete it', async () => {
      const dictation = dictate();
      const user = await thePage({
        dictating: dictation.dictating,
        recordingStore: { ...browserRecordingStore(), remove: () => Promise.reject(new Error('storage refused')) },
      });
      await user.click(mic());
      await user.click(mic());

      await dictation.transcriber.isRefusedAsEmpty();

      expect(await screen.findByText(DICTATION_RECORDING_EMPTY)).toBeInTheDocument();
      expect(screen.queryByRole('alert')).toBeNull();
      // Still on the device, to be offered again on the next load.
      expect(await keptOnTheDevice()).toBe(1);
    });
  });

  describe('a recording cut off mid-way keeps what was recorded, to transcribe', () => {
    it.each([
      {
        situation: 'the page is hidden, as when the phone is locked',
        cutOff: async () => {
          Object.defineProperty(document, 'visibilityState', { value: 'hidden', configurable: true });
          await act(async () => document.dispatchEvent(new Event('visibilitychange')));
        },
      },
      {
        situation: 'the recorder stops by itself',
        cutOff: (recorder: ReturnType<typeof aRecorder>) => recorder.current().endsByItself(),
      },
    ])('when $situation', async ({ cutOff }) => {
      const { dictating, recorder, transcriber } = dictate();
      const user = await thePage({ dictating });
      await user.click(mic());
      expect(mic()).toHaveAttribute('aria-pressed', 'true');

      try {
        await cutOff(recorder);

        expect(recorder.current().stopped).toBe(true);
        await waitFor(() => expect(transcriber.sent()).toBe(1));
        expect(await keptOnTheDevice()).toBe(1);
        await transcriber.fails();
        expect(await screen.findByRole('button', { name: 'Retry' })).toBeEnabled();
      } finally {
        Reflect.deleteProperty(document, 'visibilityState');
      }
    });
  });

  describe('Write keeps the screen on exactly while its mic is recording', () => {
    afterEach(() => {
      vi.useRealTimers();
      Reflect.deleteProperty(document, 'visibilityState');
    });

    const held = (screenLock: ReturnType<typeof aWakeLock>) => screenLock.taken.filter((one) => !one.released).length;

    it.each(['page', 'window'] as const)('holds a screen lock while recording, on the %s', async (shownAs) => {
      const { dictating } = dictate();
      const screenLock = aWakeLock();
      const user = await thePage({ dictating, wakeLock: screenLock.api, shownAs });

      await user.click(mic());

      await waitFor(() => expect(held(screenLock)).toBe(1));
      expect(screenLock.request).toHaveBeenCalledTimes(1);
    });

    it('takes no lock while the microphone is still being asked for', async () => {
      const { dictating, recorder } = dictate();
      recorder.holdsTheNextAsk();
      const screenLock = aWakeLock();
      const user = await thePage({ dictating, wakeLock: screenLock.api });

      await user.click(mic());
      await settled();
      expect(screenLock.request).not.toHaveBeenCalled();

      await recorder.allows();
      await waitFor(() => expect(held(screenLock)).toBe(1));
    });

    it('lets the screen go once the mic is tapped off, and holds none through Transcribing…', async () => {
      const { dictating, transcriber } = dictate();
      const screenLock = aWakeLock();
      const user = await thePage({ dictating, wakeLock: screenLock.api });
      await user.click(mic());
      await waitFor(() => expect(held(screenLock)).toBe(1));

      await user.click(mic());

      expect(screen.getByText('Transcribing…')).toBeInTheDocument();
      expect(held(screenLock)).toBe(0);
      await transcriber.answers('buy oat milk');
      expect(screenLock.request).toHaveBeenCalledTimes(1);
    });

    it('lets the screen go at the five-minute limit', async () => {
      const { dictating } = dictate();
      const screenLock = aWakeLock();
      await thePage({ dictating: { ...dictating, limitSeconds: 300 }, wakeLock: screenLock.api });
      vi.useFakeTimers({ toFake: ['setInterval', 'clearInterval', 'setTimeout', 'clearTimeout', 'Date'] });

      fireEvent.click(mic());
      await act(async () => {
        await vi.advanceTimersByTimeAsync(0);
      });
      expect(held(screenLock)).toBe(1);

      await act(async () => {
        await vi.advanceTimersByTimeAsync(300_000);
      });

      expect(screen.getByText('Transcribing…')).toBeInTheDocument();
      expect(held(screenLock)).toBe(0);
    });

    it('lets the screen go when the recorder ends by itself', async () => {
      const { dictating, recorder } = dictate();
      const screenLock = aWakeLock();
      const user = await thePage({ dictating, wakeLock: screenLock.api });
      await user.click(mic());
      await waitFor(() => expect(held(screenLock)).toBe(1));

      await recorder.current().endsByItself();

      expect(held(screenLock)).toBe(0);
    });

    it('lets the screen go when Capture is closed mid-recording', async () => {
      const { dictating } = dictate();
      const screenLock = aWakeLock();
      const user = await thePage({ dictating, wakeLock: screenLock.api });
      await user.click(mic());
      await waitFor(() => expect(held(screenLock)).toBe(1));

      user.unmount();

      await waitFor(() => expect(held(screenLock)).toBe(0));
    });

    it('stops with the page hidden and takes no lock when it is shown again', async () => {
      const { dictating, recorder } = dictate();
      const screenLock = aWakeLock();
      const user = await thePage({ dictating, wakeLock: screenLock.api });
      await user.click(mic());
      await waitFor(() => expect(held(screenLock)).toBe(1));

      Object.defineProperty(document, 'visibilityState', { value: 'hidden', configurable: true });
      await act(async () => document.dispatchEvent(new Event('visibilitychange')));
      // The browser lets go of the lock as it hides the page.
      screenLock.taken[0]!.takenBack();
      expect(recorder.current().stopped).toBe(true);

      Object.defineProperty(document, 'visibilityState', { value: 'visible', configurable: true });
      await act(async () => document.dispatchEvent(new Event('visibilitychange')));
      await settled();

      expect(held(screenLock)).toBe(0);
      expect(screenLock.request).toHaveBeenCalledTimes(1);
    });

    it.each([
      { situation: 'the microphone is blocked', refuses: 'NotAllowedError' },
      { situation: 'there is no microphone', refuses: 'NotFoundError' },
    ])('requests no lock when $situation', async ({ refuses }) => {
      const { dictating, recorder } = dictate();
      recorder.refusesWith(refuses);
      const screenLock = aWakeLock();
      const user = await thePage({ dictating, wakeLock: screenLock.api });

      await user.click(mic());
      await screen.findByRole('alert');

      expect(screenLock.request).not.toHaveBeenCalled();
    });

    it('holds a fresh lock for a second recording, never two at once', async () => {
      const { dictating, transcriber } = dictate();
      const screenLock = aWakeLock();
      const user = await thePage({ dictating, wakeLock: screenLock.api });
      await user.click(mic());
      await waitFor(() => expect(held(screenLock)).toBe(1));
      await user.click(mic());
      await transcriber.answers('buy oat milk');
      expect(held(screenLock)).toBe(0);

      await user.click(mic());

      await waitFor(() => expect(screenLock.taken).toHaveLength(2));
      expect(held(screenLock)).toBe(1);
      expect(screenLock.taken[0]!.released).toBe(true);
    });

    it.each([
      { situation: 'the browser has no wake lock', screenLock: () => () => undefined },
      { situation: 'the lock is refused, as under battery saver', screenLock: () => aWakeLock(true).api },
    ])('dictates as before and says nothing about the screen when $situation', async ({ screenLock }) => {
      const { dictating, transcriber } = dictate();
      const user = await thePage({ dictating, wakeLock: screenLock() });

      await user.click(mic());
      expect(await screen.findByText(/^Listening/)).toBeInTheDocument();
      await user.click(mic());
      await transcriber.answers('buy oat milk');

      expect(box()).toHaveValue('buy oat milk');
      expect(screen.queryByRole('alert')).toBeNull();
      expect(screen.queryByText(/screen/i)).toBeNull();
    });
  });

  /**
   * The note can be written formatted, by an Aa in the strip (issue 758). What
   * the editor is for is `RichDescription`'s own tests; what is proved here is
   * what Capture does around it: when it opens, what it keeps across a switch,
   * and that the form's own paths - the shortcut, files, dictation - still hold
   * with it showing. The editor's file failing to arrive is
   * CaptureNoteFormatFailed.test.tsx, which needs its own module registry.
   */
  describe('the note can be switched to formatted, and starts plain', () => {
    const aa = () => screen.getByRole('button', { name: 'Format the note' });
    const toolbar = () => screen.queryByRole('toolbar', { name: 'Formatting' });
    const formattedNote = async () => {
      await screen.findByRole('toolbar', { name: 'Formatting' });
      return screen.getByRole('textbox', { name: 'What is on your mind?' });
    };
    /** Typed straight into the plain box, newlines and all, which `type` would take for key presses. */
    const wrote = (text: string) => fireEvent.change(box(), { target: { value: text } });
    const pressCtrlEnter = (user: ReturnType<typeof userEvent.setup>) =>
      user.keyboard('{Control>}{Enter}{/Control}');

    it('opens plain, with Aa unlit and no editor drawn', async () => {
      await thePage();

      expect(box().tagName).toBe('TEXTAREA');
      expect(aa()).toHaveAttribute('aria-pressed', 'false');
      expect(toolbar()).toBeNull();
    });

    it('shows the editor once Aa is pressed, lit, and opens plain again after the form closes', async () => {
      const user = await thePage();

      await user.click(aa());
      const editor = await formattedNote();
      expect(editor.tagName).not.toBe('TEXTAREA');
      expect(aa()).toHaveAttribute('aria-pressed', 'true');

      await reloaded(user);
      expect(box().tagName).toBe('TEXTAREA');
      expect(toolbar()).toBeNull();
    });

    it('carries the words into the editor, and back to the plain box exactly as they were stored', async () => {
      const user = await thePage();
      // Not what the editor would print: `- ` it re-prints as `* `.
      wrote('Shopping\n\n- milk\n- bread');

      await user.click(aa());
      expect(await formattedNote()).toHaveTextContent('milk');
      await user.click(aa());

      expect(box()).toHaveValue('Shopping\n\n- milk\n- bread');
    });

    it('shows what the editor made as Markdown once something was done in it', async () => {
      const user = await thePage();
      wrote('Ask Ada');
      await user.click(aa());
      await formattedNote();

      await user.click(screen.getByRole('button', { name: 'bullet list' }));
      await user.click(aa());

      expect(box()).toHaveValue('* Ask Ada\n');
    });

    it("captures the editor's Markdown on the shortcut, empties the note and stays formatted", async () => {
      const user = await thePage();
      wrote('Ask Ada');
      await user.click(aa());
      await formattedNote();
      await user.click(screen.getByRole('button', { name: 'bullet list' }));

      await pressCtrlEnter(user);

      expect((await captured()).payload.message).toBe('* Ask Ada');
      await waitFor(() =>
        expect(screen.getByRole('textbox', { name: 'What is on your mind?' })).toHaveTextContent(/^$/),
      );
      expect(toolbar()).not.toBeNull();
      expect(aa()).toHaveAttribute('aria-pressed', 'true');
    });

    it('refuses an empty formatted note as it refuses an empty plain one', async () => {
      const user = await thePage();
      await user.click(aa());
      const editor = await formattedNote();

      await user.click(editor);
      await pressCtrlEnter(user);
      await settled();

      expect(everythingAsked()).not.toContain('capture_item');
    });

    it('queues a file pasted on the formatted note as a chip and writes nothing into it', async () => {
      const user = await thePage();
      await user.click(aa());
      const editor = await formattedNote();

      fireEvent.paste(editor, { clipboardData: { files: [aPhoto()], types: ['Files'], getData: () => '' } });

      expect(await screen.findByText('photo.png')).toBeVisible();
      expect(editor).toHaveTextContent(/^$/);
    });

    it('queues a file copied with its HTML and does not also put the picture into the note', async () => {
      const user = await thePage();
      await user.click(aa());
      const editor = await formattedNote();

      fireEvent.paste(editor, {
        clipboardData: {
          files: [aPhoto()],
          types: ['text/html', 'Files'],
          getData: (type: string) => (type === 'text/html' ? '<img src="https://example.test/photo.png">' : ''),
        },
      });

      expect(await screen.findByText('photo.png')).toBeVisible();
      expect(editor.querySelector('img')).toBeNull();
    });

    it('puts the words dictated into the editor', async () => {
      const { dictating, transcriber } = dictate();
      const user = await thePage({ dictating });
      await user.click(aa());
      await formattedNote();
      await user.click(mic());
      await user.click(mic());

      await transcriber.answers('Send the invoice.');

      await waitFor(() =>
        expect(screen.getByRole('textbox', { name: 'What is on your mind?' })).toHaveTextContent(/^Send the invoice\.$/),
      );
    });
  });

  describe('the attachment line names paste with this keyboard\'s key', () => {
    it.each([
      ['a Mac', 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15', '⌘V'],
      ['an iPad', 'Mozilla/5.0 (iPad; CPU OS 17_0 like Mac OS X)', '⌘V'],
      ['Windows', 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) Chrome/130.0', 'Ctrl V'],
      ['Linux', 'Mozilla/5.0 (X11; Linux x86_64) Firefox/131.0', 'Ctrl V'],
    ])('on %s it says %s', (_keyboard, userAgent, key) => {
      expect(pasteKeyFor(userAgent)).toBe(key);
    });
  });

  /**
   * "Share photos, files and links into Cockpit from Android's share sheet",
   * issue 789. The page claims what the share sheet handed over and gives it to
   * the form (tests/unit/pages/CapturePage.test.tsx); what is held becomes
   * `arrived` through `whatArrived`, as here.
   */
  describe('the Capture page puts what was shared on the note', () => {
    it('queues a shared photo as a chip, with Where on Any workspace', async () => {
      await thePage({ arrived: whatArrived([aShare({ files: [aSharedPhoto()] })]) });

      expect(await screen.findByText('photo.png')).toBeVisible();
      expect(chip('Any workspace')).toHaveAttribute('aria-pressed', 'true');
      expect(uploadAttachment).not.toHaveBeenCalled();
    });

    it('puts a shared text and link in the note, text first', async () => {
      await thePage({
        arrived: whatArrived([aShare({ text: 'Worth a read', url: 'https://example.com/a' })]),
      });

      expect(await waitFor(() => box())).toHaveValue('Worth a read\nhttps://example.com/a');
    });

    it('puts two shares on the one note, with the files of both', async () => {
      await thePage({
        arrived: whatArrived([
          aShare({ id: 'a', text: 'first', files: [aSharedPhoto('one.png')] }),
          aShare({ id: 'b', receivedAt: '2026-10-06T09:00:00.000Z', text: 'second', files: [aSharedPhoto('two.png')] }),
        ]),
      });

      expect(await screen.findByText('one.png')).toBeVisible();
      expect(screen.getByText('two.png')).toBeVisible();
      expect(box()).toHaveValue('first\n\nsecond');
    });

    it('does not say a capture was made here for one that lands which was not', async () => {
      const onCaptured = vi.fn();
      const page = await thePage({ onCaptured });

      await page.outbox.add({ id: 'earlier', message: 'Made before', workspaceId: 'ws-work', decided: false, files: [] });
      await waitFor(() => expect(sendCommand).toHaveBeenCalled());

      expect(onCaptured).not.toHaveBeenCalled();
    });

    it('refuses a shared file held without its bytes for being over the limit, by name', async () => {
      const huge = { name: 'huge.png', type: 'image/png', size: MAX_ATTACHMENT_SIZE + 1, bytes: null };
      await thePage({ arrived: whatArrived([aShare({ files: [huge] })]) });

      expect(await screen.findByRole('alert')).toHaveTextContent('"huge.png" is over the 25 MB limit.');
      expect(screen.queryByText('huge.png')).toBeNull();
    });

    it('says it has put what was shared on the note, once', async () => {
      const onPutOn = vi.fn();

      await thePage({ arrived: whatArrived([aShare({ text: 'Worth a read' })]), onPutOn });

      await waitFor(() => expect(box()).toHaveValue('Worth a read'));
      expect(onPutOn).toHaveBeenCalledTimes(1);
    });

    it('says a capture has been made here, for the page to stop saying a share was lost', async () => {
      const onCaptured = vi.fn();
      const user = await thePage({ onCaptured });

      await user.type(box(), 'Ask Ada');
      await user.click(screen.getByRole('button', { name: 'Capture' }));

      await waitFor(() => expect(onCaptured).toHaveBeenCalled());
    });

    it('refuses a shared file the Attachment rules refuse as it refuses a dropped one, and queues the rest', async () => {
      const notes = { ...aSharedPhoto('notes.zip'), type: 'application/zip' };
      await thePage({ arrived: whatArrived([aShare({ files: [notes, aSharedPhoto()] })]) });

      expect(await screen.findByText('photo.png')).toBeVisible();
      expect(screen.getByRole('alert')).toHaveTextContent('"notes.zip" is not a kind of file Cockpit accepts.');
      expect(screen.queryByText('notes.zip')).toBeNull();
    });
  });
});

/**
 * "Carry Capture's note across the update's reload" (issue 1746): the update
 * asks the mounted form for its draft (`keepCaptureForReload`), and the first
 * form of the next load takes it back once. The two update paths that call the
 * hand-over are in tests/unit/components/Updating.test.tsx.
 */
describe('Capture', () => {
describe('a note kept for the update reload', () => {
  afterEach(() => sessionStorage.clear());
  const keepNow = () => keepCaptureForReload(sessionStorage);

  it('comes back with the priority, due date, Where and Panels, and the cursor at the end of the note', async () => {
    const user = await thePage({ cameFrom: 'ws-work' });
    await user.type(box(), 'Call Jan re audit');
    await user.click(chip('High priority'));
    fireEvent.change(screen.getByLabelText('Due date'), { target: { value: '2026-10-02' } });
    await user.click(chip('Work'));
    const search = screen.getByRole('textbox', { name: 'Find a Panel to file on' });
    await user.click(search);
    await within(await screen.findByRole('list', { name: 'Panels to file on' })).findByRole('button', { name: /Falcon/ });
    await user.type(search, 'la{Enter}');
    await user.type(search, 'falc{Enter}');
    expect(peekKeptCapture(sessionStorage)).toBeNull();

    keepNow();
    await reloaded(user, { cameFrom: 'ws-work' });

    await waitFor(() => expect(box()).toHaveValue('Call Jan re audit'));
    expect(chip('High priority')).toHaveAttribute('aria-pressed', 'true');
    expect(chip(`Due ${dueDateLabel('2026-10-02')}`)).toBeVisible();
    expect(chip('Work')).toHaveAttribute('aria-pressed', 'true');
    expect(await screen.findByRole('button', { name: 'Do not file on Falcon' })).toBeVisible();
    expect(screen.getByRole('button', { name: 'Do not file on Reading list' })).toBeVisible();
    expect((box() as HTMLTextAreaElement).selectionStart).toBe('Call Jan re audit'.length);
    expect(box()).toHaveFocus();
    expect(capturedCalls()).toEqual([]);
  });

  it('comes back once: a second reload finds an empty box', async () => {
    const user = await thePage();
    await user.type(box(), 'Ask Ada');
    keepNow();
    const again = await reloaded(user);
    await waitFor(() => expect(box()).toHaveValue('Ask Ada'));

    await reloaded(again);

    expect(box()).toHaveValue('');
  });

  it('is not kept by a reload you do yourself, which asks nothing of the form', async () => {
    const user = await thePage();
    await user.type(box(), 'Ask Ada');

    await reloaded(user);

    expect(box()).toHaveValue('');
    expect(peekKeptCapture(sessionStorage)).toBeNull();
  });

  it('keeps nothing from an empty box', async () => {
    await thePage();

    keepNow();

    expect(peekKeptCapture(sessionStorage)).toBeNull();
  });

  it('says it was the desk window when it was, for the screen to reopen it', async () => {
    const user = await thePage({ shownAs: 'window' });
    await user.type(box(), 'Ask Ada');

    keepNow();

    expect(peekKeptCapture(sessionStorage)).toMatchObject({ note: 'Ask Ada', shownAs: 'window' });
  });

  it('never keeps a file', async () => {
    const user = await thePage();
    await user.type(box(), 'Ask Ada');
    fireEvent.drop(box(), carrying(aPhoto()));
    await screen.findByText('photo.png');

    keepNow();

    expect(peekKeptCapture(sessionStorage)).toMatchObject({ note: 'Ask Ada', shownAs: 'page' });
    expect(JSON.stringify(sessionStorage.getItem('cockpit.updating.kept-capture'))).not.toContain('photo');
  });

  it('tells the update whether an uncaptured file is attached, and stops once it is gone', async () => {
    const user = await thePage();
    expect(captureHoldsFiles()).toBe(false);

    fireEvent.drop(box(), carrying(aPhoto()));
    await screen.findByText('photo.png');
    expect(captureHoldsFiles()).toBe(true);

    await user.click(screen.getByRole('button', { name: 'Remove photo.png' }));
    expect(captureHoldsFiles()).toBe(false);
  });

  it('offers nothing once the form has gone', async () => {
    const user = await thePage();
    await user.type(box(), 'Ask Ada');
    (await reloaded(user)).unmount();

    keepNow();

    expect(peekKeptCapture(sessionStorage)).toBeNull();
  });
});
});
