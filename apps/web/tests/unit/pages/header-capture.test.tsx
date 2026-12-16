import 'fake-indexeddb/auto';
import { IDBFactory } from 'fake-indexeddb';
import { forgetHeldSharesStore } from '../../../src/shares';
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { signOut } from '../../../src/api/client';
import { loadCaptureNote } from '../../../src/captureForm';
import { useOpenCaptureOn } from '../../../src/captureOpener';
import type { OutboxEntry } from '../../../src/captureOutbox';
import {
  CaptureOutbox,
  OutboxProvider,
  browserOutboxStore,
  inTabLock,
  type Sender,
} from '../../../src/captureOutboxSender';
import {
  KeptRecordings,
  KeptRecordingsProvider,
  browserRecordingStore,
  type KeptRecording,
} from '../../../src/keptRecordings';
import { Layout } from '../../../src/pages/Layout';
import { keepCaptureForReload, offerCapture, peekKeptCapture } from '../../../src/keptCapture';
import { aShare, holdAShare, howManyAreHeld } from '../support/shares';

/**
 * F1: where Capture is in the header, and what it opens. That the page it opens
 * captures anything is tests/unit/pages/CapturePage.test.tsx, and the way from
 * this tab to a note in the Inbox is tests/e2e/capture.test.ts.
 */
const params: { workspaceId?: string } = {};
const held = { workspaces: [] as unknown[], items: [] as unknown[] };
const navigated = vi.hoisted(() => vi.fn());

/** The Panel of Items a + is pressed on, on the Dashboard the page below stands for. */
const FALCON = { panelId: 'p-falcon', name: 'Falcon', workspaceId: 'ws-work', dashboardId: 'd-today' };

/** What the router draws under the shell: a Panel whose + asks the shell for Capture, as PanelCard.tsx does. */
function APageWithAPanel() {
  const openCaptureOn = useOpenCaptureOn();
  return (
    <div data-testid="the-page">
      <button type="button" onClick={() => openCaptureOn?.(FALCON)}>
        Add an item to Falcon
      </button>
    </div>
  );
}

/** The address the shell is rendered at, which is what says which tab is on. */
const at = { pathname: '/w/ws-work' };

const WORK = {
  id: 'ws-work',
  tenantId: 'tenant',
  name: 'Work',
  color: '#6f62b5',
  bar: '#dbd7ee',
  ground: '#e3e1f2',
  header: '#d2cdea',
};

vi.mock('@tanstack/react-router', () => ({
  Link: ({
    children,
    className,
    style,
    to,
    title,
    onClick,
  }: {
    children?: React.ReactNode;
    className?: string;
    style?: React.CSSProperties;
    to?: string;
    title?: string;
    onClick?: React.MouseEventHandler;
  }) => (
    <a href={to} className={className} style={style} title={title} onClick={onClick}>
      {children}
    </a>
  ),
  Outlet: () => <APageWithAPanel />,
  useParams: () => params,
  useNavigate: () => (args: unknown) => Promise.resolve(navigated(args)),
  useSearch: () => ({}),
  // The address, because which tab is filled is a question about the page you
  // are on rather than about the workspace you are in: capture is in none.
  useRouterState: ({ select }: { select: (s: unknown) => unknown }) =>
    select({ location: { pathname: at.pathname } }),
}));

vi.mock('../../../src/api/useServerEvents', () => ({ useServerEvents: () => undefined }));
vi.mock('../../../src/api/client', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../../../src/api/client')>()),
  signOut: vi.fn(() => Promise.resolve()),
}));
vi.mock('../../../src/components/DashboardBar', () => ({ DashboardBar: () => null }));
vi.mock('../../../src/components/InboxPanel', () => ({
  InboxPanel: () => null,
  useInboxCount: () => null,
  InboxHeading: () => null,
  InboxChip: () => null,
}));

vi.mock('../../../src/api/queries', () => ({
  // The shell draws the account's management windows over the workspace
  // (pages/Layout.tsx). They are shut here - nothing in these cases opens
  // one - but they are mounted, so the hooks they call have to answer.
  useCommand: () => ({ mutate: () => undefined, isPending: false, error: null, reset: () => undefined }),
  // Read by every control that names a change, to say why the last one did
  // not happen (api/queries.ts).
  refusalFrom: () => null,
  useSendCommand: () => () => Promise.resolve({ ok: true, applied: true }),
  meQuery: {
    queryKey: ['me'],
    queryFn: () => Promise.resolve({ user: { id: 'user-michael', name: 'Michael' } }),
  },
  workspacesQuery: {
    queryKey: ['workspaces'],
    queryFn: () => Promise.resolve({ workspaces: held.workspaces }),
  },
  snapshotQuery: (workspaceId: string) => ({
    queryKey: ['snapshot', workspaceId],
    queryFn: () => Promise.resolve({ items: held.items, dashboards: [], panels: [], filings: [], duplicates: [] }),
  }),
}));

async function theShell({
  workspaces = [WORK],
  // Null, not undefined: `inside: undefined` would take the default below and
  // quietly render the case it is meant to be the opposite of.
  inside = 'ws-work' as string | null,
  // Derived rather than defaulted on its own, so a case cannot ask for a shell
  // the router could not produce - capture carries no workspace, and a
  // workspace address is never capture. Named only where a case is about it.
  address = inside ? `/w/${inside}` : '/capture',
  waiting = [] as OutboxEntry[],
  recordings = [] as KeptRecording[],
  sender = undefined as Sender | undefined,
}: {
  workspaces?: unknown[];
  inside?: string | null;
  address?: string;
  /** Captures kept on this browser and not landed, by whoever captured them. */
  waiting?: OutboxEntry[];
  /** Recordings kept on this browser for want of their words. */
  recordings?: KeptRecording[];
  /** Who sends what is captured, for a case where it lands; offline without one. */
  sender?: Sender;
} = {}) {
  held.workspaces = workspaces;
  at.pathname = address;
  if (inside) params.workspaceId = inside;
  else delete params.workspaceId;
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  const store = browserOutboxStore();
  for (const entry of waiting) await store.put(entry);
  // Offline, so what is waiting stays waiting while a case looks at it.
  const outbox = new CaptureOutbox({ store, sender: sender ?? NEVER_SENT, lock: inTabLock(), online: () => sender !== undefined });
  const recordingStore = browserRecordingStore();
  for (const one of recordings) await recordingStore.put(one);
  const kept = new KeptRecordings({ store: recordingStore, lock: inTabLock() });
  const { container } = render(
    <QueryClientProvider client={client}>
      <OutboxProvider value={outbox}>
        <KeptRecordingsProvider value={kept}>
          <Layout />
        </KeptRecordingsProvider>
      </OutboxProvider>
    </QueryClientProvider>,
  );
  // Waited for on the list itself rather than on something drawn from it: one
  // case is about the header holding *nothing*, and a list that has not
  // arrived yet looks exactly like that.
  await waitFor(() => expect(client.getQueryData(['workspaces'])).toBeDefined());
  return { header: within(container.querySelector('header')!), container, outbox, store, recordingStore, kept };
}

/** A recording kept on this browser for want of its words - Michael's, unless a case says whose. */
function aKeptRecording(at: string, owner = 'user-michael'): KeptRecording {
  return {
    v: 1,
    id: `recording-${at}`,
    owner,
    recordedAt: at,
    seconds: 12,
    type: 'audio/webm',
    bytes: new TextEncoder().encode('audio').buffer as ArrayBuffer,
  };
}

const NEVER_SENT: Sender = {
  capture: () => Promise.reject(new TypeError('Failed to fetch')),
  append: () => Promise.reject(new TypeError('Failed to fetch')),
  upload: () => Promise.reject(new TypeError('Failed to fetch')),
  transcribe: () => Promise.reject(new TypeError('Failed to fetch')),
};

/** A capture kept on this browser - Michael's, unless a case says whose. */
function aWaitingCapture(message: string, over: Partial<OutboxEntry> = {}): OutboxEntry {
  return {
    v: 1,
    id: `item-${message}`,
    owner: 'user-michael',
    commandId: `command-${message}`,
    capturedAt: '2026-10-01T08:00:00.000Z',
    workspaceId: 'ws-work',
    decided: true,
    message,
    typeId: 'type-task',
    files: [],
    landed: false,
    refused: null,
    ...over,
  };
}

/** A screen wide enough for a window over it (`roomForTheInbox.ts`), or a phone. */
function onA(screen: 'desk' | 'phone') {
  vi.stubGlobal('matchMedia', () => ({
    matches: screen === 'desk',
    addEventListener: () => undefined,
    removeEventListener: () => undefined,
  }));
}

// The form is fetched behind the shell: fetched first here, so no test waits on how fast this computer reads it.
beforeAll(loadCaptureNote, 60_000);

beforeEach(() => {
  // A browser of its own for every case: nothing kept by the last one.
  globalThis.indexedDB = new IDBFactory();
  forgetHeldSharesStore();
});

afterEach(() => {
  vi.unstubAllGlobals();
  navigated.mockClear();
  held.items = [];
  vi.mocked(signOut).mockClear();
});

/** The color an element is filled with, as the browser reports it back. */
function filledWith(element: Element | null | undefined): string {
  return (element as HTMLElement | null)?.style.backgroundColor ?? '';
}

/**
 * The Capture control inside a Workspace: the button above the Inbox at a
 * desk, and the first link of the bottom bar on a phone (`onA` says which).
 */
function theCaptureControl() {
  return screen.queryByRole('button', { name: /^Capture/ }) ?? screen.getByRole('link', { name: /Capture/ });
}

describe('Capture', () => {
  /**
   * Which tab reads as the page you are on. The tab wore the selected look at
   * all times, and the app opens inside a workspace, so on startup two tabs
   * claimed to be the screen you were looking at; the reason it no longer does
   * is in pages/Layout.tsx, at the tab itself.
   *
   * jsdom lays nothing out, so "reads as selected" is the fill and the weight
   * it is drawn with, which is the whole of what the shell decides.
   */
  describe('capture wears the selected look only while you are on it', () => {
    it('is not a tab in the header while you are in a workspace, which is where the app opens', async () => {
      const { header } = await theShell({ inside: 'ws-work' });

      expect(header.queryByRole('link', { name: 'Capture' })).toBeNull();
    });

    it('is the open pill on the capture page, as any open tab is', async () => {
      onA('desk');
      const { header } = await theShell({ inside: null, address: '/capture' });

      const capture = header.getByRole('link', { name: 'Capture' });
      expect(capture.className).toContain('bg-accent-tint');
      expect(capture.className).toContain('font-medium');
    });

    it('is plain text outside a workspace on any other page', async () => {
      onA('desk');
      const { header } = await theShell({ inside: null, address: '/start' });

      const capture = header.getByRole('link', { name: 'Capture' });
      expect(capture.className).not.toContain('bg-accent-tint');
      expect(capture.className).not.toContain('font-medium');
    });
  });

  describe('capture is the first tab in the header outside a workspace, and the first thing left to right inside one', () => {
    it('opens the capture page, ahead of the workspaces and outside their strip', async () => {
      onA('desk');
      const { header } = await theShell({ inside: null });

      const capture = header.getByRole('link', { name: 'Capture' });
      expect(capture).toHaveAttribute('href', '/capture');
      // Not one of the workspaces: what it captures belongs to none of them.
      expect(
        within(header.getByRole('navigation', { name: 'Workspaces' })).queryByText('Capture'),
      ).toBeNull();
    });

    it('is the button above the Inbox at a desk, before the Inbox’s own name', async () => {
      onA('desk');
      const { container } = await theShell();

      const column = container.querySelector('aside') as HTMLElement;
      const button = within(column).getByRole('button', { name: /^Capture/ });
      expect(button).toHaveAttribute('title', 'Capture (C)');
      expect(within(column).getAllByRole('button')[0]).toBe(button);
    });

    it('is the first of the phone’s bottom bar, before the Inbox', async () => {
      onA('phone');
      await theShell();

      const bar = screen.getByRole('navigation', { name: 'Phone' });
      expect(bar.firstElementChild).toBe(within(bar).getByRole('link', { name: /Capture/ }));
      expect(bar.firstElementChild).toHaveAttribute('href', '/capture');
    });

    it('is a square button in the narrow strip the Inbox folds to, so Capture stays where it was', async () => {
      onA('desk');
      localStorage.setItem('cockpit.inbox-collapsed', '1');
      try {
        const { container } = await theShell();

        expect(container.querySelector('aside')).toBeNull();
        const square = screen.getByRole('button', { name: 'Capture' });
        expect(square.className).toContain('size-8');
        expect(square.parentElement!.className).toContain('w-10');
        expect(square).toHaveAttribute('title', 'Capture (C)');
      } finally {
        localStorage.removeItem('cockpit.inbox-collapsed');
      }
    });

    it('is gone for an account with no workspaces, which has nowhere to capture from', async () => {
      const { header } = await theShell({ workspaces: [] });

      expect(header.queryByRole('link', { name: 'Capture' })).toBeNull();
    });
  });

  /**
   * Capture is in no workspace, which is what it means - and the band under the
   * workspace tabs once read "no workspace" as "a settings page", so Manage
   * workspaces and Manage types came up over it and its sheet squeezed into a
   * column of prose width. Found in the browser on staging.
   *
   * The case that told capture apart from a settings page went with the
   * settings pages: the account's lists are windows over the workspace now
   * (components/ManageWindow.tsx), so no address is drawn differently from any
   * other and there is nothing left for capture to be mistaken for. What is
   * left to hold is the height, which is what that bug cost.
   */
  describe('the capture page is a sheet like every other screen under the shell', () => {
    it('draws no second row under the header, there being no Dashboards or Inbox to put in it', async () => {
      const { container } = await theShell({ inside: null });

      expect(container.querySelector('[data-band]')).toBeNull();
    });
  });

  /**
   * The tab and `C` are one way in: a window over the screen at a desk, the
   * page on a phone ("Capture over the screen you are on, and open it with C",
   * issue 536). The form's own rules are components/CaptureNote.test.tsx.
   */
  describe('the tab and C open Capture over the screen at a desk, and the page on a phone', () => {
    const theWindow = () => screen.queryByRole('dialog', { name: 'Capture' });

    it('opens a window from the button above the Inbox at a desk, leaving the address alone', async () => {
      onA('desk');
      await theShell();

      await userEvent.click(theCaptureControl());

      expect(theWindow()).toBeVisible();
      expect(navigated).not.toHaveBeenCalled();
    });

    it('opens the same window from C, with the note box focused', async () => {
      onA('desk');
      await theShell();

      fireEvent.keyDown(document.body, { key: 'c' });

      expect(theWindow()).toBeVisible();
      await waitFor(() => expect(screen.getByLabelText('What is on your mind?')).toHaveFocus());
    });

    it('starts Where on the Workspace you are in', async () => {
      onA('desk');
      await theShell({ workspaces: [WORK, { ...WORK, id: 'ws-home', name: 'Home' }], inside: 'ws-home' });

      fireEvent.keyDown(document.body, { key: 'c' });

      expect(await screen.findByRole('button', { name: 'Home' })).toHaveAttribute('aria-pressed', 'true');
      expect(screen.getByRole('button', { name: 'Any workspace' })).toHaveAttribute('aria-pressed', 'false');
    });

    it('closes when the Captured line opens the Item, which is then what you are looking at', async () => {
      onA('desk');
      await theShell({
        sender: {
          ...NEVER_SENT,
          capture: async (payload) => {
            held.items = [{ id: payload.itemId, workspaceId: 'ws-work', title: 'Reply to Bart' }];
            return { ok: true, applied: true };
          },
        },
      });
      fireEvent.keyDown(document.body, { key: 'c' });
      await userEvent.type(await screen.findByLabelText('What is on your mind?'), 'Reply to Bart');
      await userEvent.click(screen.getByRole('button', { name: 'Capture' }));

      await userEvent.click(await screen.findByRole('button', { name: /^Captured “Reply to Bart”/ }));

      await waitFor(() => expect(theWindow()).toBeNull());
      expect(navigated).toHaveBeenCalledTimes(1);
    });

    it('closes on Escape', async () => {
      onA('desk');
      await theShell();
      fireEvent.keyDown(document.body, { key: 'C' });

      await userEvent.keyboard('{Escape}');

      await waitFor(() => expect(theWindow()).toBeNull());
    });

    it('opens one window when C is pressed twice', async () => {
      onA('desk');
      await theShell();

      fireEvent.keyDown(document.body, { key: 'c' });
      fireEvent.keyDown(document.body, { key: 'c' });

      expect(screen.getAllByRole('dialog', { name: 'Capture' })).toHaveLength(1);
    });

    it('leaves the control a link to the page on a phone, opening no window', async () => {
      onA('phone');
      await theShell();

      const link = theCaptureControl();
      expect(link).toHaveAttribute('href', '/capture');
      fireEvent.click(link);
      expect(theWindow()).toBeNull();
    });

    it('goes to the page from C on a phone, carrying the workspace it was pressed in', async () => {
      onA('phone');
      await theShell({ inside: 'ws-work' });

      fireEvent.keyDown(document.body, { key: 'c' });

      expect(theWindow()).toBeNull();
      expect(navigated).toHaveBeenCalledWith({
        to: '/capture',
        state: { captureFrom: 'ws-work' },
      });
    });

    it.each([{ screen: 'desk' as const }, { screen: 'phone' as const }])('says the key in the control’s tooltip on a $screen', async ({ screen: size }) => {
      onA(size);
      await theShell();

      expect(theCaptureControl()).toHaveAttribute('title', 'Capture (C)');
    });
  });

  /**
   * A Panel's + came to add one note, so Capture opened from it goes once the
   * note is kept ("Close Capture after one note when a Panel's + opened it",
   * issue 1320); the way in decides, not the chips. The page's own return to
   * the Dashboard is tests/unit/pages/CapturePage.test.tsx, and when the form
   * says a note is kept is components/CaptureNote.test.tsx.
   */
  /**
   * "Carry Capture's note across the update's reload" (issue 1746): the screen
   * that reloads reopens the window over itself, and the Capture inside it
   * takes the note back (CaptureNote.test.tsx). Kept here as the update's
   * reload leaves it: a draft handed over by a Capture that was the window.
   */
  describe('the window an update reloaded comes back over the same screen', () => {
    const theWindow = () => screen.queryByRole('dialog', { name: 'Capture' });
    const keptFromTheWindow = (note: string) => {
      const release = offerCapture({
        draft: () => ({ note, priority: null, due: null, where: 'ws-work', panels: [], shownAs: 'window' }),
        hasFiles: () => false,
      });
      keepCaptureForReload(sessionStorage);
      release();
    };
    afterEach(() => sessionStorage.clear());

    it('reopens at a desk with the note in it', async () => {
      onA('desk');
      keptFromTheWindow('Call Jan re audit');

      await theShell();

      expect(theWindow()).toBeVisible();
      await waitFor(() => expect(screen.getByLabelText('What is on your mind?')).toHaveValue('Call Jan re audit'));
      expect(peekKeptCapture(sessionStorage)).toBeNull();
    });

    it('opens nothing when no note was kept', async () => {
      onA('desk');

      await theShell();

      expect(theWindow()).toBeNull();
    });

    it('opens nothing on a phone, and drops the note so a later Capture does not find it', async () => {
      onA('phone');
      keptFromTheWindow('Call Jan re audit');

      await theShell();

      expect(theWindow()).toBeNull();
      expect(peekKeptCapture(sessionStorage)).toBeNull();
    });
  });

  describe('Capture opened from a Panel’s + closes once one note is kept, and the tab and C leave it open for the next', () => {
    const theWindow = () => screen.queryByRole('dialog', { name: 'Capture' });
    const box = () => screen.getByLabelText('What is on your mind?');
    const capture = async (note: string) => {
      await userEvent.type(box(), note);
      await userEvent.click(screen.getByRole('button', { name: 'Capture' }));
    };

    it('closes the window at a desk, the note kept in the outbox and filed on that Panel', async () => {
      onA('desk');
      const { store } = await theShell();
      await userEvent.click(screen.getByRole('button', { name: 'Add an item to Falcon' }));
      expect(screen.getByRole('button', { name: 'Do not file on Falcon' })).toBeVisible();

      await capture('Reply to Bart');

      await waitFor(() => expect(theWindow()).toBeNull());
      expect(await store.all()).toEqual([
        expect.objectContaining({ message: 'Reply to Bart', workspaceId: 'ws-work', panelIds: ['p-falcon'] }),
      ]);
      expect(navigated).not.toHaveBeenCalled();
    });

    it.each([
      {
        situation: 'the Panel taken off File on',
        before: () => userEvent.click(screen.getByRole('button', { name: 'Do not file on Falcon' })),
      },
      {
        situation: 'another Workspace picked',
        before: () => userEvent.click(screen.getByRole('button', { name: 'Home' })),
      },
    ])('still closes with $situation first, since the way in decides and not the chips', async ({ before }) => {
      onA('desk');
      await theShell({ workspaces: [WORK, { ...WORK, id: 'ws-home', name: 'Home' }] });
      await userEvent.click(screen.getByRole('button', { name: 'Add an item to Falcon' }));
      await before();

      await capture('Reply to Bart');

      await waitFor(() => expect(theWindow()).toBeNull());
    });

    it.each([
      {
        situation: 'the button',
        open: () => userEvent.click(theCaptureControl()),
      },
      {
        situation: 'C',
        open: async () => {
          fireEvent.keyDown(document.body, { key: 'c' });
        },
      },
    ])('stays open from $situation, with the Captured line beside the button', async ({ open }) => {
      onA('desk');
      await theShell();
      await open();

      await capture('Reply to Bart');

      expect(await screen.findByText(/^Captured “Reply to Bart”/)).toBeVisible();
      expect(theWindow()).toBeVisible();
    });

    it('hands the Panel and its Dashboard to the page on a phone, opening no window', async () => {
      onA('phone');
      await theShell();

      await userEvent.click(screen.getByRole('button', { name: 'Add an item to Falcon' }));

      expect(theWindow()).toBeNull();
      expect(navigated).toHaveBeenCalledWith({
        to: '/capture',
        state: { captureFrom: 'ws-work', captureOn: FALCON },
      });
    });
  });

  describe('C opens Capture only when nothing else has the keys', () => {
    it('types a c into a field instead', async () => {
      onA('desk');
      await theShell();
      const field = document.createElement('input');
      document.body.append(field);
      field.focus();

      fireEvent.keyDown(field, { key: 'c' });

      expect(screen.queryByRole('dialog', { name: 'Capture' })).toBeNull();
      field.remove();
    });

    it('does nothing while a menu or another window is open', async () => {
      onA('desk');
      await theShell();
      const open = document.createElement('div');
      open.setAttribute('role', 'menu');
      document.body.append(open);

      fireEvent.keyDown(document.body, { key: 'c' });

      expect(screen.queryByRole('dialog', { name: 'Capture' })).toBeNull();
      open.remove();
    });

    it.each([
      { chord: 'Ctrl+C', held: { ctrlKey: true } },
      { chord: 'Alt+C', held: { altKey: true } },
      { chord: '⌘C', held: { metaKey: true } },
    ])('does nothing for $chord, so Ctrl+C still copies', async ({ held: modifier }) => {
      onA('desk');
      await theShell();

      fireEvent.keyDown(document.body, { key: 'c', ...modifier });

      expect(screen.queryByRole('dialog', { name: 'Capture' })).toBeNull();
    });
  });

  /** "Keep a capture made offline, and send it once a connection gets through" (issue 610). */
  describe('the Capture control counts what has not landed, only while there is any', () => {
    /** The number on the control, or none while nothing waits. */
    const counted = () => theCaptureControl().querySelector('[title$="not sent yet"]')?.textContent ?? null;

    it.each([
      { situation: 'nothing waiting', waiting: [], reads: null },
      { situation: 'two waiting', waiting: [aWaitingCapture('one'), aWaitingCapture('two')], reads: '2' },
      {
        situation: 'one the server refused, which needs you',
        waiting: [aWaitingCapture('refused', { refused: 'workspace ws-work not found' })],
        reads: '1',
      },
      { situation: 'only somebody else’s waiting', waiting: [aWaitingCapture('theirs', { owner: 'user-bob' })], reads: null },
    ])('reads $reads with $situation, at a desk and on a phone', async ({ waiting, reads }) => {
      for (const size of ['desk', 'phone'] as const) {
        onA(size);
        await theShell({ waiting });

        await waitFor(() => expect(counted()).toBe(reads));
        cleanup();
      }
    });

    it('drops the count once the last one lands', async () => {
      onA('desk');
      const { outbox } = await theShell({ waiting: [aWaitingCapture('one')] });
      await waitFor(() => expect(counted()).toBe('1'));

      await outbox.remove('item-one');

      await waitFor(() => expect(counted()).toBeNull());
    });
  });
});

describe('Offline', () => {
  /**
   * The logon page's own wipe leaves waiting captures alone
   * (tests/unit/components/CaptureNote.test.tsx), so signing out is the one
   * way they go - and never without being asked.
   */
  describe('signing out never loses a capture without asking', () => {
    const signOutFromTheMenu = async () => {
      const user = userEvent.setup();
      await user.click(await screen.findByRole('button', { name: 'Profile' }));
      await user.click(await screen.findByRole('menuitem', { name: 'Sign out' }));
      return user;
    };

    it('signs out as it always has with nothing waiting, asking nothing', async () => {
      await theShell();

      await signOutFromTheMenu();

      await waitFor(() => expect(signOut).toHaveBeenCalled());
      expect(screen.queryByRole('alertdialog')).toBeNull();
    });

    it('asks first with two waiting, and Cancel keeps both and stays signed in', async () => {
      const { store } = await theShell({ waiting: [aWaitingCapture('one'), aWaitingCapture('two')] });
      await waitFor(() => expect(theCaptureControl()).toHaveTextContent('2'));

      const user = await signOutFromTheMenu();
      const question = await screen.findByRole('alertdialog');
      expect(question).toHaveTextContent("2 captures haven't been sent and will be lost");

      await user.click(within(question).getByRole('button', { name: 'Cancel' }));

      expect(signOut).not.toHaveBeenCalled();
      expect(navigated).not.toHaveBeenCalledWith({ to: '/signin' });
      expect(await store.all()).toHaveLength(2);
    });

    it('signs out and loses both once confirmed', async () => {
      const { store } = await theShell({ waiting: [aWaitingCapture('one'), aWaitingCapture('two')] });
      await waitFor(() => expect(theCaptureControl()).toHaveTextContent('2'));

      const user = await signOutFromTheMenu();
      await user.click(
        await screen.findByRole('button', { name: 'Sign out, losing what has not been sent' }),
      );

      await waitFor(() => expect(signOut).toHaveBeenCalled());
      expect(await store.all()).toEqual([]);
    });
  });
});

describe('Capture', () => {
  /**
   * "Keep a recording Write could not transcribe, with Retry" (issue 1044): a
   * recording waiting for its words is its recorder's on the outbox's terms, so
   * their confirmed sign-out is the one way it goes besides its words landing.
   * Who it is offered to is tests/unit/components/CaptureNote.test.tsx.
   */
  describe('a waiting recording belongs to whoever recorded it', () => {
    const signOutFromTheMenu = async () => {
      const user = userEvent.setup();
      await user.click(await screen.findByRole('button', { name: 'Profile' }));
      await user.click(await screen.findByRole('menuitem', { name: 'Sign out' }));
      return user;
    };

    it.each([
      {
        situation: 'a recording waiting',
        waiting: [],
        question: "1 recording hasn't been transcribed and will be lost",
      },
      {
        situation: 'a capture and a recording waiting',
        waiting: [aWaitingCapture('one')],
        question: "1 capture hasn't been sent, and 1 recording hasn't been transcribed; all will be lost",
      },
    ])('is deleted only by a confirmed sign-out, which asks first, with $situation', async ({ waiting, question }) => {
      const { recordingStore, kept } = await theShell({
        waiting,
        recordings: [aKeptRecording('2026-10-12T07:00:00.000Z')],
      });
      await waitFor(() => expect(kept.getShown()).toHaveLength(1));

      let user = await signOutFromTheMenu();
      const asked = await screen.findByRole('alertdialog');
      expect(asked).toHaveTextContent(question);
      await user.click(within(asked).getByRole('button', { name: 'Cancel' }));
      expect(signOut).not.toHaveBeenCalled();
      expect(await recordingStore.all()).toHaveLength(1);

      user = await signOutFromTheMenu();
      await user.click(await screen.findByRole('button', { name: 'Sign out, losing what has not been sent' }));

      await waitFor(() => expect(signOut).toHaveBeenCalled());
      expect(await recordingStore.all()).toEqual([]);
    });

    it('leaves somebody else’s recording on the device, asking nothing', async () => {
      const { recordingStore } = await theShell({
        recordings: [aKeptRecording('2026-10-12T07:00:00.000Z', 'user-bob')],
      });

      await signOutFromTheMenu();

      await waitFor(() => expect(signOut).toHaveBeenCalled());
      expect(screen.queryByRole('alertdialog')).toBeNull();
      expect(await recordingStore.all()).toHaveLength(1);
    });
  });
});

describe('Capture', () => {
  describe('a share is never lost to signing in, and signing out removes it', () => {
    it('empties the shares held on this device when somebody signs out', async () => {
      await holdAShare(aShare({ text: 'Worth a read' }));
      await theShell();
      const user = userEvent.setup();

      await user.click(await screen.findByRole('button', { name: 'Profile' }));
      await user.click(await screen.findByRole('menuitem', { name: 'Sign out' }));

      await waitFor(() => expect(signOut).toHaveBeenCalled());
      expect(await howManyAreHeld()).toBe(0);
    });
  });
});
