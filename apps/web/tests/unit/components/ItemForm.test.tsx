import 'fake-indexeddb/auto';
import { createElement, useEffect, useRef, useState } from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import type {
  Addition,
  ChildRow,
  Attachment,
  Conversation,
  DigestStory,
  Mailbox,
  Filing,
  Item,
  Panel,
  PossibleDuplicate,
  Priority,
  RewriteHistoryEntry,
  WorkspaceSnapshot,
} from '@cockpit/shared';
import { dayOf, daysOnFrom } from '@cockpit/shared';
import type { Whiteboards } from '@cockpit/shared/board';
import type { StageList } from '@cockpit/shared/stages';
import { cardWanted } from '../../../src/boardFocus';
import { changes } from '../../../src/api/changes';
import { CommandRefused, attachmentUrl, uploadAttachment } from '../../../src/api/client';
import { makeADraft } from '../../../src/api/drafts';
import { askToFollowAnEmail } from '../../../src/followEmailAsk';
import { dateTimeLabel, momentDateLabel, timeOfDayLabel, weekdayDayYearLabel } from '../../../src/dateFormat';
import { ItemForm, changesOnThePage, whatChanged } from '../../../src/components/ItemForm';
import { AssistantTakes } from '../../../src/itemForm';
import { openItemPage } from '../../../src/phoneItemPage';
import { DESCRIPTION_TEXT_CLASS } from '../../../src/description/textClass';
import { DEADLINE_PILLS, dueDateLabel } from '../../../src/dueDate';
import { dueSevenDaysOut, dueToday, dueTomorrow } from '../../../src/dueDateShortcuts';
import { THE_BAR_LASTS_MS, UndoWhatJustHappened } from '../../../src/undo';
import { forgetEverySavedRead, restoreSavedReads, saveRead } from '../../../src/persistence';
import { resetStanding, stand } from '../../../src/offline';
import { aHistoryEntrySavedBeforePanelsFiledOn } from '../support/savedReads';
import { aClipboard } from '../support/clipboard';
import { deviceIsIn, deviceSpeaks } from '../support/timeZone';

// The draft's request, replaced at the client's edge: what the form shows meanwhile is its part ("Email… makes a Gmail draft the Item then follows", issue 1708).
vi.mock('../../../src/api/drafts', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../../../src/api/drafts')>()),
  makeADraft: vi.fn(),
}));

// The phone page's chips, which a case can make fail to draw as a chunk that never arrived would ("The fields could not load").
// The window *Follow an email…* opens is drawn once, beside the app (components/FollowEmailWindow.test.tsx): the form's part is asking for it.
vi.mock('../../../src/followEmailAsk', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../../../src/followEmailAsk')>()),
  askToFollowAnEmail: vi.fn(),
}));

vi.mock('../../../src/components/ItemFormChips', async (importOriginal) => {
  const real = await importOriginal<typeof import('../../../src/components/ItemFormChips')>();
  return {
    ...real,
    default: (props: import('../../../src/components/ItemFormChips').ItemFormChipsProps) => {
      if (chipsGoneWrong.now) throw new Error('chunk failed');
      return createElement(real.default, props);
    },
  };
});
const chipsGoneWrong = vi.hoisted(() => ({ now: false }));

vi.mock('../../../src/api/client', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../../../src/api/client')>()),
  uploadAttachment: vi.fn(() => Promise.resolve({ ok: true as const, applied: true })),
  // Read for an Item the Workspace's read does not hold, before saying it is gone ("Fetch a Workspace's finished Items the first time All items opens", issue 1434): nothing finished here.
  fetchFinishedItems: vi.fn(() => Promise.resolve({ items: [], filings: [], attachments: [] })),
}));

/**
 * F1: the form's own behaviour and its wiring. What a saved text survives is a
 * real column with a real cap, proved through the real interface in
 * apps/api/tests/integration/http/item-changes.test.ts; what is asked here is
 * what the form sends, and what it does not.
 */

const held = vi.hoisted(() => ({
  items: [] as Item[],
  filings: [] as Filing[],
  /** Which Item holds which (issue 1825). */
  children: [] as ChildRow[],
  /** The Workspace's whiteboards ("Brainstorming: give every Dashboard a whiteboard of its own", issue 1829). */
  whiteboards: undefined as Whiteboards | undefined,
  /** The Workspace's stage lists, which the Panels' `stageListId` name (issue 1895). */
  stageLists: [] as StageList[],
  navigate: vi.fn(),
  panels: [] as Panel[],
  dashboards: [] as { id: string; name: string }[],
  duplicates: [] as PossibleDuplicate[],
  attachments: [] as Attachment[],
  additions: [] as Addition[],
  conversations: [] as Conversation[],
  mailboxes: [] as Mailbox[],
  /** The reading digest's stories, found by Item id (issue 2447). */
  stories: [] as DigestStory[],
  /** How the Workspace's sources want an address on a phone, where a case needs it (issue 1837). */
  phoneLinks: undefined as Record<string, unknown> | undefined,
  /** Sources the Workspace names beyond the usual three, where a case needs one. */
  alsoNamed: {} as Record<string, string>,
  agentRuns: [] as { id: string; itemId: string }[],
  itemFormPresentation: 'centered' as 'centered' | 'docked',
  followUpDays: 3,
  replyDays: 1,
  send: vi.fn(() => Promise.resolve({ ok: true as const, applied: true })),
  close: vi.fn(),
  open: vi.fn(),
  show: vi.fn(),
  reportDocked: vi.fn(),
  /** What the form tells the shell to ask it before the assistant moves the screen. */
  reportUnsaved: vi.fn(),
  /** What the assistant's column takes beside the page, 0 while it is closed. */
  chatTakes: 0,
  quietly: false,
  /** Holds every read of the snapshot until it settles, where a test needs one still in flight. */
  gate: undefined as Promise<void> | undefined,
  settleQuiet: vi.fn(),
  openItemId: 'item-1' as string | undefined,
  /** What the page's address names: the Workspace, or none (the phone Capture page). */
  params: { workspaceId: 'ws-work' } as { workspaceId?: string },
  /** What the item's history reads back, how long a read of it takes, and whether it fails. */
  history: [] as RewriteHistoryEntry[],
  historyGate: undefined as Promise<void> | undefined,
  historyFails: false,
}));

vi.mock('@tanstack/react-router', () => ({
  useParams: () => held.params,
  useNavigate: () => held.navigate,
}));

vi.mock('../../../src/itemForm', async () => ({
  AssistantTakes: (await import('react')).createContext(0),
  useItemForm: () => ({ openItemId: held.openItemId, close: held.close }),
  useOpenItem: () => held.open,
  useDockedItem: () => ({ openId: null, show: held.show }),
  useReportDocked: () => held.reportDocked,
  useReportUnsaved: () => held.reportUnsaved,
  useQuietOpening: () => () => held.quietly,
  useSettleQuietOpening: () => held.settleQuiet,
}));

/**
 * The description's editor, replaced by a box that takes text and says what is
 * in it. This file is about what the form sends and what it does not; what the
 * editor keeps is tests/unit/description/syntax.test.ts, and when it appears is
 * tests/unit/components/DescriptionBox.test.tsx. Left real, every test here
 * would mount a 115KB editor to type one word into it.
 *
 * **Uncontrolled, like the real one.** Milkdown owns its document once it is
 * made and ignores a new `initial` fed into the same instance
 * (`DescriptionBox.tsx`), so this seeds its own state once at mount and never
 * resyncs - a controlled stand-in would pass every test here whether or not
 * the form actually remounted the box for a reading it filled the boxes with
 * ("Offer the other readings when a captured note says two things", issue
 * 297).
 */
function FakeRichDescription({
  initial,
  onChange,
  editable,
  uploadImage,
  reading = false,
  focusWhenReady = false,
  onExpand,
  expandedAs,
  newSection,
}: {
  /** *+ New section*: where the form says it goes and the heading it gives, drawn as words; what the press writes is RichDescription.test.tsx's. */
  newSection?: { place: 'top' | 'bottom'; heading: () => string } | undefined;
  /** *Expand*, offered where the form can draw the description as the whole window; and the header that window draws, which names the Item's status. */
  onExpand?: (() => void) | undefined;
  expandedAs?: { title: string; status: string; onBack: () => void } | undefined;
  initial: string;
  onChange: (markdown: string) => void;
  editable: boolean;
  uploadImage?: (file: File) => { src: string; uploaded: Promise<void> };
  reading?: boolean;
  focusWhenReady?: boolean;
}) {
  const [value, setValue] = useState(initial);
  const box = useRef<HTMLTextAreaElement>(null);
  const text = useRef(initial);
  const write = (next: string) => {
    text.current = next;
    setValue(next);
    onChange(next);
  };
  useEffect(() => {
    if (focusWhenReady) box.current?.focus();
  }, [focusWhenReady]);
  // Read, the text is drawn rather than boxed: a link in it as `[words](address)` becomes a link.
  if (reading) {
    return (
      <div aria-label="Description" aria-readonly={!editable} data-testid="the-description-read">
        {initial.split(/(\[[^\]]+\]\([^)]+\))/).map((part, at) => {
          const link = /^\[([^\]]+)\]\(([^)]+)\)$/.exec(part);
          return link ? (
            <a key={at} href={link[2]}>
              {link[1]}
            </a>
          ) : (
            <span key={at}>{part}</span>
          );
        })}
      </div>
    );
  }
  return (
    <>
      {onExpand && (
        <button type="button" onClick={onExpand}>
          Expand
        </button>
      )}
      {newSection && <div data-testid="new-section">{`${newSection.heading()} at the ${newSection.place}`}</div>}
      {expandedAs && <div data-testid="expanded-header">{`${expandedAs.title} · ${expandedAs.status}`}</div>}
      {/* An image put in at the end of the text at once, and taken back out
          if the upload fails - what the real editor does with the form's
          upload, in tests/unit/description/RichDescription.test.tsx. Ahead
          of the text, where the real toolbar is, so Tab out of the text
          still leaves the description. */}
      {uploadImage && (
        <input
          type="file"
          aria-label="Image to put in the description"
          onChange={(event) => {
            const file = event.target.files![0]!;
            const { src, uploaded } = uploadImage(file);
            const put = `![${file.name}](${src})`;
            write(text.current + put);
            uploaded.catch(() => write(text.current.replace(put, '')));
          }}
        />
      )}
      <textarea
        ref={box}
        aria-label="Description"
        // The real editor's text carries this class, which is how the form
        // tells a drop into the text from one anywhere else.
        className={DESCRIPTION_TEXT_CLASS}
        disabled={!editable}
        value={value}
        onChange={(event) => write(event.target.value)}
      />
    </>
  );
}

vi.mock('../../../src/description/RichDescription', () => ({
  default: FakeRichDescription,
}));

vi.mock('../../../src/api/queries', async (importOriginal) => ({
  // What the undo bar says of a change that did not happen is the real wording.
  whyNotDone: (await importOriginal<typeof import('../../../src/api/queries')>()).whyNotDone,
  useSendCommand: () => held.send,
  // What a filing is built on: the Panel as it stands now, which is what `held` holds.
  useLatestSnapshot: () => async () => ({ filings: held.filings, items: held.items, panels: held.panels, children: held.children, stageLists: held.stageLists }),
  workspacesQuery: {
    queryKey: ['workspaces'],
    queryFn: async () => ({ workspaces: [{ id: 'ws-work', name: 'Work' }] }),
  },
  refusalFrom: ({ error }: { error: unknown }) => (error instanceof Error ? error.message : null),
  // Keyed on the item alone, and answering what `held` holds when it is asked,
  // so a re-read is the form's own doing and not a new key's.
  rewriteHistoryForItemQuery: (itemId: string) => ({
    queryKey: ['rewriteHistory', 'item', itemId],
    queryFn: async () => {
      await held.historyGate;
      if (held.historyFails) throw new Error('rewrite history failed: 503');
      return { entries: held.history };
    },
    staleTime: 0,
  }),
  snapshotQuery: (workspaceId: string) => ({
    queryKey: [
      'snapshot',
      workspaceId,
      held.items,
      held.filings,
      held.children,
      held.panels,
      held.dashboards,
      held.duplicates,
      held.attachments,
      held.additions,
      held.conversations,
      held.mailboxes,
      held.stories,
      held.itemFormPresentation,
      held.whiteboards,
      held.stageLists,
    ],
    queryFn: async (): Promise<WorkspaceSnapshot> => {
      await held.gate;
      return {
        workspace: { id: 'ws-work', tenantId: 'tenant' },
        items: held.items,
        filings: held.filings,
        children: held.children,
        panels: held.panels,
        dashboards: held.dashboards,
        duplicates: held.duplicates,
        attachments: held.attachments,
        additions: held.additions,
        conversations: held.conversations,
        mailboxes: held.mailboxes,
        stories: held.stories,
        agentRuns: held.agentRuns,
        itemFormPresentation: held.itemFormPresentation,
        followUpDays: held.followUpDays,
        replyDays: held.replyDays,
        stageLists: held.stageLists,
        // What the Workspace calls each source (issue 927).
        sourceNames: { teams: 'Microsoft Teams', gmail: 'Gmail', ...held.alsoNamed },
        ...(held.phoneLinks ? { phoneLinks: held.phoneLinks } : {}),
        mailSources: ['gmail', 'outlook'],
        ...(held.whiteboards ? { whiteboards: held.whiteboards } : {}),
        messageLinks: {
          teams: ['teams.microsoft.com', 'teams.live.com', 'teams.cloud.microsoft'].map((host) => ({ host, pathStart: '/l/message/' })),
        },
      } as unknown as WorkspaceSnapshot;
    },
  }),
}));

function anItem(over: Partial<Item> = {}): Item {
  return {
    id: 'item-1',
    tenantId: 'tenant',
    workspaceId: 'ws-work',
    workspaceDecided: true,
    source: 'internal',
    sourceId: null,
    sourceLink: null,
    sender: null,
    sourceTimestamp: null,
    capturedMessage: 'Ask Novy about part 11',
    textsSettledAt: null,
    textsProposedAt: null,
    readings: null,
    proposedPanelId: null,
    proposedPanelReason: null,
    proposedPanelFit: null,
    waitingSince: null,
    stageId: null,
    endingId: null,
    category: null,
    colour: null,
    sourceResolvedAt: null,
    title: 'Part 11',
    description: null,
    nextAction: null,
    completedAt: null,
    startedAt: null,
    priority: null,
    prioritySetAt: null,
    dueDateChosenAt: null,
    capturedTimeZone: null,
    dueDate: null,
    dueDateSetAt: null,
    unseen: false,
    deletedAt: null,
    createdAt: '2026-08-12T10:00:00.000Z',
    updatedAt: '2026-08-12T10:00:00.000Z',
    ...over,
  };
}

function anAttachment(over: Partial<Attachment> = {}): Attachment {
  return {
    id: 'attachment-1',
    tenantId: 'tenant',
    itemId: 'item-1',
    filename: 'receipt.png',
    size: 2048,
    contentType: 'image/png',
    createdAt: '2026-09-16T10:00:00.000Z',
    ...over,
  };
}

async function theForm(
  item: Item = anItem(),
  alsoInTheInbox: Item[] = [],
  withUndo = false,
) {
  held.items = [item, ...alsoInTheInbox];
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  theClient = client;
  const tree = (
    <AssistantTakes.Provider value={held.chatTakes}>
      <QueryClientProvider client={client}>
        <ItemForm />
      </QueryClientProvider>
    </AssistantTakes.Provider>
  );
  render(withUndo ? <UndoWhatJustHappened>{tree}</UndoWhatJustHappened> : tree);
  await screen.findByLabelText('Title');
  await theEditorHasArrived();
  return userEvent.setup();
}

let theClient: QueryClient;

const aPanelNamed = (id: string, name: string): Panel =>
  ({ id, tenantId: 't', dashboardId: 'd1', name, kind: 'items', neverPropose: false, filter: null, sort: null }) as Panel;

/**
 * What the server would do with a change, so the page can be seen reading it
 * back: the stored Item takes the title, the priority or the Panel, and the
 * page is told to read again.
 */
function applyingWhatIsSent() {
  held.send.mockImplementation((async (change: { name: string; payload: Record<string, unknown> }) => {
    if (change.name === 'set_title') held.items = [{ ...held.items[0]!, title: change.payload.title as string }];
    if (change.name === 'set_priority') held.items = [{ ...held.items[0]!, priority: change.payload.priority as Priority }];
    if (change.name === 'add_item_to_panel') {
      held.filings = [...held.filings, { panelId: change.payload.panelId as string, itemId: 'item-1', position: held.filings.length }];
    }
    await theClient.invalidateQueries();
    return { ok: true as const, applied: true };
  }) as never);
}

/**
 * The window's width is what makes the form a page, read at the width
 * Capture becomes a page at (`ROOM_FOR_THE_INBOX_PX`), so each case sets it.
 */
async function atWidth<T>(width: number, run: () => Promise<T>): Promise<T> {
  const original = window.innerWidth;
  Object.defineProperty(window, 'innerWidth', { configurable: true, value: width });
  try {
    return await run();
  } finally {
    Object.defineProperty(window, 'innerWidth', { configurable: true, value: original });
  }
}

/** A phone's page for an Item as it opens: editable in place, with Close in the header and nothing focused. */
async function thePhonePage(item: Item = anItem(), alsoInTheInbox: Item[] = [], withUndo = false) {
  held.items = [item, ...alsoInTheInbox];
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  theClient = client;
  const tree = (
    <QueryClientProvider client={client}>
      <ItemForm />
    </QueryClientProvider>
  );
  render(withUndo ? <UndoWhatJustHappened>{tree}</UndoWhatJustHappened> : tree);
  await screen.findByLabelText('Title');
  await theEditorHasArrived();
  return userEvent.setup();
}

/** `theForm`, for the describes that wrap it with a wait of their own. */
const theFormOpened = theForm;

/**
 * The editor is fetched behind the form, so for a tick the description is the
 * read-only stand-in that says it is coming. Typing into that would be typing
 * into nothing.
 */
async function theEditorHasArrived() {
  await waitFor(() => expect(screen.getByLabelText('Description')).not.toHaveAttribute('readonly'));
}

const imageInput = () => screen.getByLabelText('Image to put in the description');
const aPhoto = () => new File(['bytes'], 'photo.png', { type: 'image/png' });
/** Matches that file by name, since two `File`s compare equal whatever they hold. */
const aPhotoFile = expect.objectContaining({ name: 'photo.png' });

/** An upload held in flight until the test lands it, answering the attachment id it was sent with. */
function heldUpload() {
  let land = () => {};
  let fail = (_failure: unknown) => {};
  vi.mocked(uploadAttachment).mockImplementation(
    () =>
      new Promise((resolve, reject) => {
        land = () => resolve({ ok: true as const, applied: true });
        fail = reject;
      }),
  );
  return {
    land: () =>
      act(async () => {
        land();
      }),
    fail: (failure: unknown) =>
      act(async () => {
        fail(failure);
      }),
    attachmentId: () => vi.mocked(uploadAttachment).mock.calls[0]![0].attachmentId,
  };
}

const titleBox = () => screen.getByLabelText('Title');
const priorityFlag = (level: string) => screen.getByRole('button', { name: `${level} priority` });
const descriptionBox = () => screen.getByLabelText('Description');
const nextActionBox = () => screen.getByLabelText('Next action');
const sent = () =>
  held.send.mock.calls.map((call) => (call as unknown as [{ name: string }])[0]);

beforeEach(() => {
  cleanup();
  localStorage.clear();
  // A file uploaded by the last test is still drawn on its Item until a read has covered it.
  changes.forgetAnswered();
  held.send.mockClear();
  held.send.mockImplementation(() => Promise.resolve({ ok: true as const, applied: true }));
  held.close.mockClear();
  held.open.mockClear();
  held.show.mockClear();
  held.reportDocked.mockClear();
  held.reportUnsaved.mockClear();
  held.chatTakes = 0;
  held.quietly = false;
  held.gate = undefined;
  held.filings = [];
  held.agentRuns = [];
  held.panels = [];
  held.dashboards = [];
  held.children = [];
  held.whiteboards = undefined;
  held.stageLists = [];
  held.replyDays = 1;
  held.navigate.mockClear();
  held.duplicates = [];
  held.attachments = [];
  held.additions = [];
  held.conversations = [];
  held.mailboxes = [];
  held.alsoNamed = {};
  held.phoneLinks = undefined;
  held.stories = [];
  held.itemFormPresentation = 'centered';
  held.openItemId = 'item-1';
  held.params = { workspaceId: 'ws-work' };
  held.history = [];
  held.historyGate = undefined;
  held.historyFails = false;
  vi.mocked(uploadAttachment).mockClear();
  vi.mocked(uploadAttachment).mockResolvedValue({ ok: true as const, applied: true });
});

/** The desk form's Status chip, and the pick of one from its menu. */
const statusChip = () => screen.getByTitle('Status');
const pickStatus = async (user: ReturnType<typeof userEvent.setup>, name: string) => {
  await user.click(statusChip());
  await user.click(await screen.findByRole('menuitemradio', { name }));
};
/** A phone's chips keep all but four behind *More…*; a desk's line has no such button. */
const openMore = async (user: ReturnType<typeof userEvent.setup>) => {
  const more = screen.queryByRole('button', { name: 'More…' });
  if (more) await user.click(more);
};
/** *Wait for reply…* on the fields line, which asks how long. */
const pickWait = async (user: ReturnType<typeof userEvent.setup>) => {
  await openMore(user);
  await user.click(screen.getByRole('button', { name: 'Wait for reply…' }));
};
/** The *Waiting since* pill and the entry chosen from it: *Wait again…* or *Stop waiting*. */
const fromThePill = async (user: ReturnType<typeof userEvent.setup>, name: 'Wait again…' | 'Stop waiting') => {
  await openMore(user);
  await user.click(screen.getByRole('button', { name: /^Waiting since/ }));
  await user.click(await screen.findByRole('menuitem', { name }));
};
/** What the Status menu lists, once opened: statuses only, the wait being no status (issue 1953). */
const theStatusMenuEntries = async (user: ReturnType<typeof userEvent.setup>) => {
  await user.click(statusChip());
  return entriesOf(await screen.findByRole('menu'));
};
/** Every entry of an open menu, whatever its kind, as written. */
const entriesOf = (menu: HTMLElement) =>
  [...menu.querySelectorAll('[role^="menuitem"]')].map((entry) => entry.textContent?.replace('✓', ''));

describe('Item editing', () => {
  describe('saving asks only for what changed', () => {
    // A pure decision over the item and the boxes, so the situations live here
    // rather than being driven through the form one keystroke at a time.
    it.each([
      {
        situation: 'the title edited and nothing else',
        draft: { title: 'Part 12', description: '', priority: null, dueDate: null, status: 'to_do' as const, started: false },
        asks: { title: 'Part 12' },
      },
      {
        situation: 'the description written and nothing else',
        draft: { title: 'Part 11', description: 'Tolerances', priority: null, dueDate: null, status: 'to_do' as const, started: false },
        asks: { description: 'Tolerances' },
      },
      {
        situation: 'both',
        draft: { title: 'Part 12', description: 'Tolerances', priority: null, dueDate: null, status: 'to_do' as const, started: false },
        asks: { title: 'Part 12', description: 'Tolerances' },
      },
      {
        situation: 'neither',
        draft: { title: 'Part 11', description: '', priority: null, dueDate: null, status: 'to_do' as const, started: false },
        asks: {},
      },
      // Adding a space to the end of a title is not a change to the title: the
      // space would not be stored either.
      {
        situation: 'a title with a space added to the end',
        draft: { title: 'Part 11 ', description: '', priority: null, dueDate: null, status: 'to_do' as const, started: false },
        asks: {},
      },
      // Emptied is cleared, and there is no third state to send.
      {
        situation: 'a description emptied',
        stored: { title: 'Part 11', description: 'Tolerances', priority: null, dueDate: null, status: 'to_do' as const, started: false },
        draft: { title: 'Part 11', description: '   ', priority: null, dueDate: null, status: 'to_do' as const, started: false },
        asks: { description: null },
      },
      {
        situation: 'a description that was never there and is still empty',
        draft: { title: 'Part 11', description: '', priority: null, dueDate: null, status: 'to_do' as const, started: false },
        asks: {},
      },
      {
        situation: 'the priority changed and nothing else',
        draft: { title: 'Part 11', description: '', priority: 'high' as const, dueDate: null, status: 'to_do' as const, started: false },
        asks: { priority: 'high' },
      },
      {
        situation: 'the priority cleared to none',
        stored: { title: 'Part 11', description: '', priority: 'low' as const, dueDate: null, status: 'to_do' as const, started: false },
        draft: { title: 'Part 11', description: '', priority: null, dueDate: null, status: 'to_do' as const, started: false },
        asks: { priority: null },
      },
      {
        situation: 'a priority left as it was',
        stored: { title: 'Part 11', description: '', priority: 'normal' as const, dueDate: null, status: 'to_do' as const, started: false },
        draft: { title: 'Part 11', description: '', priority: 'normal' as const, dueDate: null, status: 'to_do' as const, started: false },
        asks: {},
      },
      {
        situation: 'a due date set on an item that had none',
        draft: { title: 'Part 11', description: '', priority: null, dueDate: '2026-09-30', status: 'to_do' as const, started: false },
        asks: { dueDate: '2026-09-30' },
      },
      {
        situation: 'a due date changed to another date',
        stored: { title: 'Part 11', description: '', priority: null, dueDate: '2026-09-30', status: 'to_do' as const, started: false },
        draft: { title: 'Part 11', description: '', priority: null, dueDate: '2026-10-15', status: 'to_do' as const, started: false },
        asks: { dueDate: '2026-10-15' },
      },
      {
        situation: 'a due date cleared',
        stored: { title: 'Part 11', description: '', priority: null, dueDate: '2026-09-30', status: 'to_do' as const, started: false },
        draft: { title: 'Part 11', description: '', priority: null, dueDate: null, status: 'to_do' as const, started: false },
        asks: { dueDate: null },
      },
      {
        situation: 'the status set to done',
        draft: { title: 'Part 11', description: '', priority: null, dueDate: null, status: 'done' as const, started: false },
        asks: { status: 'done' },
      },
      {
        situation: 'the status set to in progress',
        draft: { title: 'Part 11', description: '', priority: null, dueDate: null, status: 'in_progress' as const, started: false },
        asks: { status: 'in_progress' },
      },
      {
        situation: 'a due date left as it was',
        stored: { title: 'Part 11', description: '', priority: null, dueDate: '2026-09-30', status: 'to_do' as const, started: false },
        draft: { title: 'Part 11', description: '', priority: null, dueDate: '2026-09-30', status: 'to_do' as const, started: false },
        asks: {},
      },
      {
        // One change for the wait and the due date it gives (issue 1463); the status is its own.
        situation: 'a wait for a reply chosen',
        stored: { title: 'Part 11', description: '', priority: null, dueDate: '2026-12-01', status: 'to_do' as const, started: false },
        draft: { title: 'Part 11', description: '', priority: null, dueDate: '2026-10-26', status: 'to_do' as const, started: false, wait: { days: 3, dueDate: '2026-10-26' } },
        asks: { wait: 3 },
      },
      {
        situation: 'a wait for a reply chosen, then another due date typed',
        draft: { title: 'Part 11', description: '', priority: null, dueDate: '2026-10-30', status: 'to_do' as const, started: false, wait: { days: 3, dueDate: '2026-10-26' } },
        asks: { wait: 3, dueDate: '2026-10-30' },
      },
      {
        situation: 'a wait for a reply chosen, then the due date cleared back to none',
        draft: { title: 'Part 11', description: '', priority: null, dueDate: null, status: 'to_do' as const, started: false, wait: { days: 3, dueDate: '2026-10-26' } },
        asks: { wait: 3, dueDate: null },
      },
      {
        situation: 'a wait for a reply already written, chosen alike again',
        stored: { title: 'Part 11', description: '', priority: null, dueDate: '2026-10-26', status: 'to_do' as const, started: false, waiting: true, wait: { days: 3, dueDate: '2026-10-26' } },
        draft: { title: 'Part 11', description: '', priority: null, dueDate: '2026-10-26', status: 'to_do' as const, started: false, waiting: true, wait: { days: 3, dueDate: '2026-10-26' } },
        asks: {},
      },
    ])('$situation', ({ stored, draft, asks }) => {
      // Nothing waits unless the case says so.
      const nothingWaits = { waiting: false, wait: null, nextAction: '', category: null, colour: null, repeat: null };
      expect(
        whatChanged(
          { ...nothingWaits, ...(stored ?? { title: 'Part 11', description: '', priority: null, dueDate: null, status: 'to_do' as const, started: false }) },
          { ...nothingWaits, ...draft },
        ),
      ).toEqual(asks);
    });

    describe('counts what the phone page says it holds, as the fields that moved and the Panels filed on', () => {
      const opened = { title: 'Part 11', description: '', priority: null, dueDate: null, status: 'to_do' as const, started: false, waiting: false, wait: null, nextAction: '', category: null, colour: null, repeat: null, stage: null, ended: null };
      it.each([
        { situation: 'nothing changed', now: {}, panels: false, count: 0 },
        { situation: 'the title changed', now: { title: 'Part 12' }, panels: false, count: 1 },
        { situation: 'the title and the priority changed', now: { title: 'Part 12', priority: 'high' as const }, panels: false, count: 2 },
        { situation: 'the title changed and was typed back', now: { title: 'Part 11' }, panels: false, count: 0 },
        { situation: 'a space added to the title, which is no change', now: { title: 'Part 11 ' }, panels: false, count: 0 },
        { situation: 'a Panel filed on from the page', now: {}, panels: true, count: 1 },
        { situation: 'a title and a Panel', now: { title: 'Part 12' }, panels: true, count: 2 },
      ])('$situation: $count', ({ now, panels, count }) => {
        expect(changesOnThePage(opened as never, { ...opened, ...now } as never, panels)).toBe(count);
      });
    });

    it('sends a change for each box that moved, and closes', async () => {
      const user = await theForm();

      await user.clear(titleBox());
      await user.type(titleBox(), 'Part 12');
      await user.type(descriptionBox(), 'Tolerances');
      await user.click(screen.getByRole('button', { name: 'Save' }));

      await waitFor(() => expect(held.close).toHaveBeenCalledTimes(1));
      expect(sent().map((change) => change.name)).toEqual(['set_title', 'set_description']);
    });

    describe('sets the Next action in a field under the title, by the form’s usual rule', () => {
      it('changes it on Save, and sends nothing for it before', async () => {
        const user = await theForm();

        await user.type(nextActionBox(), 'Call Tom');
        expect(sent()).toHaveLength(0);
        await user.click(screen.getByRole('button', { name: 'Save' }));

        await waitFor(() => expect(held.close).toHaveBeenCalledTimes(1));
        expect(held.send).toHaveBeenCalledTimes(1);
        expect(sent()[0]).toMatchObject({ name: 'set_next_action', payload: { nextAction: 'Call Tom' } });
      });

      it('changes nothing on Cancel', async () => {
        const user = await theForm();

        await user.type(nextActionBox(), 'Call Tom');
        await user.click(screen.getByRole('button', { name: 'Cancel' }));

        expect(held.send).not.toHaveBeenCalled();
      });

      it('changes it at once when docked, as the field is left', async () => {
        held.itemFormPresentation = 'docked';
        const user = await theForm();

        await user.type(nextActionBox(), 'Call Tom');
        await user.tab();

        await waitFor(() => expect(sent().map((change) => change.name)).toEqual(['set_next_action']));
        expect(sent()[0]).toMatchObject({ payload: { nextAction: 'Call Tom' } });
      });

      it('clears it when the field is emptied, docked', async () => {
        held.itemFormPresentation = 'docked';
        const user = await theForm(anItem({ nextAction: 'Call Tom' }));

        expect(nextActionBox()).toHaveValue('Call Tom');
        await user.clear(nextActionBox());
        await user.tab();

        await waitFor(() => expect(sent()).toHaveLength(1));
        expect(sent()[0]).toMatchObject({ name: 'set_next_action', payload: { nextAction: '' } });
      });

      it('holds 200 characters', async () => {
        const user = await theForm();

        await user.click(nextActionBox());
        await user.paste('x'.repeat(250));

        expect(nextActionBox()).toHaveValue('x'.repeat(200));
      });

      it.each([
        { situation: 'at a desk', width: 1280 },
        { situation: 'on a phone', width: 390 },
      ])('sits directly under the title $situation', async ({ width }) => {
        await atWidth(width, async () => {
          if (width < 768) await thePhonePage();
          else await theForm();

          expect(titleBox().closest('label')!.nextElementSibling).toBe(nextActionBox().closest('label'));
        });
      });
    });

    // Against the live item this inverted: an edit arriving while the form was
    // open moved the item and not the untouched box, so Save read the box as
    // edited and wrote the value it was opened with back over the newer one.
    it('leaves a box alone that only the world changed, not the person', async () => {
      held.items = [anItem()];
      const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
      // A fresh element each time: passing the identical one back lets React
      // bail out of the re-render, and the query never sees its new key.
      const shell = () => (
        <QueryClientProvider client={client}>
          <ItemForm />
        </QueryClientProvider>
      );
      const { rerender } = render(shell());
      await screen.findByLabelText('Title');
      await theEditorHasArrived();
      const user = userEvent.setup();
      await user.type(descriptionBox(), 'Tolerances');

      // The title moves underneath, as a change from another device or the
      // assistant does when it arrives over the live updates stream. The box
      // nobody typed in follows it, with its baseline (issue 2409).
      held.items = [anItem({ title: 'Renamed elsewhere' })];
      rerender(shell());
      await waitFor(() => expect(screen.getByRole('heading')).toHaveTextContent('Renamed elsewhere'));
      await waitFor(() => expect(titleBox()).toHaveValue('Renamed elsewhere'));

      await user.click(screen.getByRole('button', { name: 'Save' }));

      await waitFor(() => expect(held.close).toHaveBeenCalledTimes(1));
      // The description only. A title change here would put a title back over
      // the rename nobody in this form asked to undo.
      expect(sent().map((change) => change.name)).toEqual(['set_description']);
    });

    describe('an open form follows a change made elsewhere, and never loses what was typed', () => {
      const opened = async () => {
        held.items = [anItem()];
        const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
        const shell = () => (
          <QueryClientProvider client={client}>
            <ItemForm />
          </QueryClientProvider>
        );
        const { rerender } = render(shell());
        await screen.findByLabelText('Title');
        await theEditorHasArrived();
        return { user: userEvent.setup(), changedElsewhere: (over: Parameters<typeof anItem>[0]) => {
          held.items = [anItem(over)];
          rerender(shell());
        } };
      };

      it('with nothing typed, shows the new values', async () => {
        const { changedElsewhere } = await opened();

        changedElsewhere({ title: 'Renamed by the assistant', description: 'Words the assistant wrote' });

        await waitFor(() => expect(titleBox()).toHaveValue('Renamed by the assistant'));
        await waitFor(() => expect(descriptionBox()).toHaveTextContent('Words the assistant wrote'));
      });

      it('with a title being typed, keeps that title, and the other fields follow', async () => {
        const { user, changedElsewhere } = await opened();
        await user.clear(titleBox());
        await user.type(titleBox(), 'My own title');

        changedElsewhere({ title: 'Renamed by the assistant', description: 'Words the assistant wrote' });

        await waitFor(() => expect(descriptionBox()).toHaveTextContent('Words the assistant wrote'));
        expect(titleBox()).toHaveValue('My own title');
      });

      it('with a description being typed, keeps it as typed', async () => {
        const { user, changedElsewhere } = await opened();
        await user.type(descriptionBox(), 'Tolerances');

        changedElsewhere({ title: 'Renamed by the assistant', description: 'Words the assistant wrote' });

        await waitFor(() => expect(titleBox()).toHaveValue('Renamed by the assistant'));
        expect(descriptionBox()).toHaveTextContent('Tolerances');
        expect(descriptionBox()).not.toHaveTextContent('Words the assistant wrote');
      });

      it('docked, keeps a title whose write is refused while the Item still holds the old one', async () => {
        held.itemFormPresentation = 'docked';
        let refuse: (error: Error) => void = () => {};
        held.send.mockImplementation((() => new Promise((_, reject) => (refuse = reject))) as never);
        const { user, changedElsewhere } = await opened();
        const old = anItem().title;
        await user.clear(titleBox());
        await user.type(titleBox(), 'My own title');
        await user.tab();
        await waitFor(() => expect(sent().map((change) => change.name)).toEqual(['set_title']));

        // The Item shows the title on its way, then the refusal puts it back before the answer reaches the form.
        changedElsewhere({ title: 'My own title' });
        await waitFor(() => expect(screen.getByRole('heading')).toHaveTextContent('My own title'));
        changedElsewhere({ title: old });
        await waitFor(() => expect(screen.getByRole('heading')).toHaveTextContent(old));
        await act(async () => refuse(new Error('That title is taken.')));

        expect(await screen.findByRole('alert')).toHaveTextContent('That title is taken.');
        expect(titleBox()).toHaveValue('My own title');
      });
    });

    it('sends nothing at all when nothing was touched', async () => {
      const user = await theForm();

      await user.click(screen.getByRole('button', { name: 'Save' }));

      await waitFor(() => expect(held.close).toHaveBeenCalledTimes(1));
      expect(held.send).not.toHaveBeenCalled();
    });
  });

  /**
   * "Show and edit an item's priority" (issue 433): a third field beside
   * title and description, sent only on Save and only when it moved - the
   * same rule the boxes above already follow.
   */
  describe('priority is edited from the form', () => {
    it('says which level it is, lighting only the item’s own', async () => {
      await theForm(anItem({ priority: 'normal' }));

      expect(priorityFlag('Normal')).toHaveAttribute('aria-pressed', 'true');
      expect(priorityFlag('Low')).toHaveAttribute('aria-pressed', 'false');
      expect(priorityFlag('High')).toHaveAttribute('aria-pressed', 'false');
    });

    it('lights none for an item with no priority', async () => {
      await theForm(anItem({ priority: null }));

      for (const level of ['Low', 'Normal', 'High']) {
        expect(priorityFlag(level)).toHaveAttribute('aria-pressed', 'false');
      }
    });

    it('moves a level to another with one press', async () => {
      const user = await theForm(anItem({ priority: 'high' }));

      await user.click(priorityFlag('Low'));
      await user.click(screen.getByRole('button', { name: 'Save' }));

      await waitFor(() => expect(held.close).toHaveBeenCalledTimes(1));
      expect(sent()[0]).toMatchObject({ name: 'set_priority', payload: { priority: 'low' } });
    });

    it('sends only a priority change when only the priority changed', async () => {
      const user = await theForm(anItem({ priority: null }));

      await user.click(priorityFlag('High'));
      await user.click(screen.getByRole('button', { name: 'Save' }));

      await waitFor(() => expect(held.close).toHaveBeenCalledTimes(1));
      expect(sent().map((change) => change.name)).toEqual(['set_priority']);
      expect(sent()[0]).toMatchObject({ payload: { priority: 'high' } });
    });

    it('sends a priority change alongside whichever other fields changed', async () => {
      const user = await theForm(anItem({ priority: null }));

      await user.clear(titleBox());
      await user.type(titleBox(), 'Part 12');
      await user.click(priorityFlag('Low'));
      await user.click(screen.getByRole('button', { name: 'Save' }));

      await waitFor(() => expect(held.close).toHaveBeenCalledTimes(1));
      expect(sent().map((change) => change.name)).toEqual(['set_title', 'set_priority']);
    });

    it('sends a priority change of null when the lit flag is pressed again', async () => {
      const user = await theForm(anItem({ priority: 'normal' }));

      await user.click(priorityFlag('Normal'));
      await user.click(screen.getByRole('button', { name: 'Save' }));

      await waitFor(() => expect(held.close).toHaveBeenCalledTimes(1));
      expect(sent().map((change) => change.name)).toEqual(['set_priority']);
      expect(sent()[0]).toMatchObject({ payload: { priority: null } });
    });
  });

  /**
   * "Show and set an item's due date" (issue 462): a fourth field beside
   * title, description and priority, sent only on Save and only when it
   * moved - the same rule the boxes above already follow.
   */
  describe('due date is edited from the form', () => {
    const dueDateBox = () => screen.getByLabelText('Due date');

    it('opens with the item’s own due date filled in', async () => {
      await theForm(anItem({ dueDate: '2026-09-30' }));

      expect(dueDateBox()).toHaveValue('2026-09-30');
    });

    it('opens empty for an item with no due date', async () => {
      await theForm(anItem({ dueDate: null }));

      expect(dueDateBox()).toHaveValue('');
    });

    it('sends only a due date change when only the due date changed', async () => {
      const user = await theForm(anItem({ dueDate: null }));

      fireEvent.change(dueDateBox(), { target: { value: '2026-09-30' } });
      await user.click(screen.getByRole('button', { name: 'Save' }));

      await waitFor(() => expect(held.close).toHaveBeenCalledTimes(1));
      expect(sent().map((change) => change.name)).toEqual(['set_due_date']);
      expect(sent()[0]).toMatchObject({ payload: { dueDate: '2026-09-30' } });
    });

    it('sends a due date change alongside whichever other fields changed', async () => {
      const user = await theForm(anItem({ dueDate: null }));

      await user.clear(titleBox());
      await user.type(titleBox(), 'Part 12');
      fireEvent.change(dueDateBox(), { target: { value: '2026-09-30' } });
      await user.click(screen.getByRole('button', { name: 'Save' }));

      await waitFor(() => expect(held.close).toHaveBeenCalledTimes(1));
      expect(sent().map((change) => change.name)).toEqual(['set_title', 'set_due_date']);
    });

    it('sends a due date change of null when cleared on an item that has one', async () => {
      const user = await theForm(anItem({ dueDate: '2026-09-30' }));

      fireEvent.change(dueDateBox(), { target: { value: '' } });
      await user.click(screen.getByRole('button', { name: 'Save' }));

      await waitFor(() => expect(held.close).toHaveBeenCalledTimes(1));
      expect(sent().map((change) => change.name)).toEqual(['set_due_date']);
      expect(sent()[0]).toMatchObject({ payload: { dueDate: null } });
    });
  });

  /**
   * "Give the item's form more room, and put clutter out of the way" (issue
   * 480): one-click alongside typing one directly. What each shortcut
   * actually computes is tests/unit/dueDateShortcuts.test.ts's own claim;
   * what is asked here is
   * that pressing one fills the field with it, overriding whatever was
   * already there, and that typing afterwards still wins.
   */
  describe('setting a due date has one-click shortcuts alongside typing one directly', () => {
    const dueDateBox = () => screen.getByLabelText('Due date');

    it('offers exactly Today, Tmrw and +7d, in that order', async () => {
      await theForm(anItem({ dueDate: null }));

      const offered = screen
        .getAllByRole('button', { name: /^(Today|Tmrw|Fri|\+7d)$/ })
        .map((button) => button.textContent);

      expect(offered).toEqual(['Today', 'Tmrw', '+7d']);
    });

    it.each([
      { situation: 'Today', button: 'Today', shortcut: dueToday },
      { situation: 'Tmrw', button: 'Tmrw', shortcut: dueTomorrow },
      { situation: '+7d', button: '+7d', shortcut: dueSevenDaysOut },
    ])('$situation fills the field, overriding a due date already there', async ({ button, shortcut }) => {
      await theForm(anItem({ dueDate: '2020-01-01' }));

      // The clock pinned, the same reason `ItemRow.test.tsx`'s own waited-time
      // cases pin it: the field and this assertion both read "now" (the
      // component at click time, this expectation right after), and two live
      // `new Date()` calls landing either side of a real day boundary is
      // exactly the flake the testing skill's "inject time" rule exists for.
      // `fireEvent`, not `user.click`, since userEvent's own small delays
      // between event stages block on the real timers fake ones replace.
      vi.useFakeTimers();
      vi.setSystemTime(new Date('2026-09-18T09:00:00.000Z'));
      try {
        fireEvent.click(screen.getByRole('button', { name: button }));

        expect(dueDateBox()).toHaveValue(shortcut(new Date()));
      } finally {
        vi.useRealTimers();
      }
    });

    it('typing over a shortcut still wins', async () => {
      const user = await theForm(anItem({ dueDate: null }));

      await user.click(screen.getByRole('button', { name: '+7d' }));
      fireEvent.change(dueDateBox(), { target: { value: '2026-01-01' } });

      expect(dueDateBox()).toHaveValue('2026-01-01');
    });
  });

  /**
   * Said rather than shown: the row that opened this form was labelled by the
   * title, and the title box sits directly under the heading, so drawing it
   * would put the same words on the form twice. It is still announced, which is
   * what a dialog has to do.
   */
  describe('the form says which item is open', () => {
    it.each([
      { situation: 'an item with a title', item: {}, named: 'Part 11' },
      // Reachable by clearing a title somebody had written: the captured
      // message does not come back as a name, here or on the row.
      {
        situation: 'an item nobody has named',
        item: { title: '', capturedMessage: 'Ask Novy about part 11' },
        named: 'Untitled',
      },
    ])('$situation', async ({ item, named }) => {
      await theForm(anItem(item));

      expect(screen.getByRole('heading')).toHaveTextContent(named);
    });

    // Said and not drawn, which is the whole point: the title box under it
    // holds the same words, and a heading showing them too is the duplicate
    // this removed. Asserted on the class because a 1px-clipped element is
    // still visible to jsdom, so nothing else here can tell the two apart -
    // that it reads correctly on screen is the walk in
    // tests/e2e/item-editing.test.ts.
    it('does not draw the name it announces', async () => {
      await theForm();

      expect(screen.getByRole('heading')).toHaveClass('sr-only');
    });
  });

  /**
   * "Open a captured Item's form from the Captured line" (issue 1639): the
   * address carries the Item alone, so the form finds its Workspace among the
   * copies the tab already holds.
   */
  describe('the form opens on the Workspace that holds the Item, not only the page’s', () => {
    /** Lets whatever the form would have started, start. */
    const settled = () =>
      act(async () => {
        for (let i = 0; i < 50; i++) await new Promise((resolve) => setImmediate(resolve));
      });
    const aCopyHolding = (...items: Item[]) => ({ items, filings: [], panels: [], dashboards: [], duplicates: [] });
    /** The form drawn over a tab that already holds these Workspaces' copies. */
    async function overTab(copies: Record<string, Item[]>, page: { workspaceId?: string }) {
      held.params = page;
      held.items = [anItem()];
      const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
      for (const [workspaceId, items] of Object.entries(copies)) {
        client.setQueryData(['snapshot', workspaceId], aCopyHolding(...items));
      }
      render(
        <QueryClientProvider client={client}>
          <ItemForm />
        </QueryClientProvider>,
      );
      return client;
    }
    /** The Workspaces whose copy the form itself went on to read. */
    const readByTheForm = (client: QueryClient) =>
      client
        .getQueryCache()
        .findAll({ queryKey: ['snapshot'] })
        .filter((query) => query.queryKey.length > 2)
        .map((query) => query.queryKey[1]);

    it.each([
      { situation: 'the page names that Workspace', page: { workspaceId: 'ws-home' }, readFrom: 'ws-home' },
      { situation: 'the page names another Workspace', page: { workspaceId: 'ws-work' }, readFrom: 'ws-home' },
      { situation: 'the page names none, as the phone Capture page', page: {}, readFrom: 'ws-home' },
    ])('opens from it when $situation', async ({ page, readFrom }) => {
      const client = await overTab({ 'ws-work': [], 'ws-home': [anItem()] }, page);

      expect(await screen.findByLabelText('Title')).toHaveValue('Part 11');
      expect(readByTheForm(client)).toEqual([readFrom]);
    });

    it('prefers the page’s own Workspace where it holds the Item too', async () => {
      const client = await overTab({ 'ws-home': [anItem()], 'ws-work': [anItem()] }, { workspaceId: 'ws-work' });

      expect(await screen.findByLabelText('Title')).toHaveValue('Part 11');
      expect(readByTheForm(client)).toEqual(['ws-work']);
    });

    it('draws nothing, and reads nothing, where the page names none and no held Workspace has the Item', async () => {
      const client = await overTab({ 'ws-home': [] }, {});

      await settled();
      expect(screen.queryByLabelText('Title')).toBeNull();
      expect(readByTheForm(client)).toEqual([]);
    });
  });

  describe('the boxes are closed while a save is in flight', () => {
    // What is sent is worked out before the round trip, so a keystroke landing
    // during it would go into a draft nobody reads and be lost when the form
    // closes - the opposite of the promise the refusal path makes.
    it('takes nothing more while it is saving', async () => {
      const user = await theForm();
      let letItLand: (() => void) | undefined;
      held.send.mockImplementation(
        () =>
          new Promise((settle) => {
            letItLand = () => settle({ ok: true as const, applied: true });
          }),
      );

      await user.type(descriptionBox(), 'Tolerances');
      await user.click(screen.getByRole('button', { name: 'Save' }));

      await waitFor(() => expect(descriptionBox()).toBeDisabled());
      expect(titleBox()).toBeDisabled();
      expect(priorityFlag('High')).toBeDisabled();
      letItLand?.();
      await waitFor(() => expect(held.close).toHaveBeenCalledTimes(1));
    });
  });

  describe('a save that did not land keeps the form open', () => {
    // A change made against an older version of an item is answered with a 200
    // and `applied: false` rather than refused, so a form that read only "it
    // did not throw" would close on it and take what was typed with it.
    it('says the item changed elsewhere, and keeps what was typed', async () => {
      const user = await theForm();
      held.send.mockImplementation(() => Promise.resolve({ ok: true as const, applied: false }));

      await user.type(descriptionBox(), 'Tolerances');
      await user.click(screen.getByRole('button', { name: 'Save' }));

      await waitFor(() => expect(screen.getByRole('alert')).toHaveTextContent(/changed somewhere else/));
      expect(held.close).not.toHaveBeenCalled();
      expect(descriptionBox()).toHaveValue('Tolerances');
    });

    // The two texts are sent one after the other, so the first can land and the
    // second not. A second Save must then send only what is still missing:
    // re-sending a title that is already stored bumps its time and would drop a
    // genuinely newer edit from somewhere else as stale.
    it('asks only for what is still missing when a second save follows a half one', async () => {
      const user = await theForm();
      await user.clear(titleBox());
      await user.type(titleBox(), 'Part 12');
      await user.type(descriptionBox(), 'Tolerances');

      let sends = 0;
      held.send.mockImplementation(() => {
        sends += 1;
        return Promise.resolve({ ok: true as const, applied: sends === 1 });
      });
      await user.click(screen.getByRole('button', { name: 'Save' }));
      await waitFor(() => expect(screen.getByRole('alert')).toBeInTheDocument());

      held.send.mockClear();
      held.send.mockImplementation(() => Promise.resolve({ ok: true as const, applied: true }));
      await user.click(screen.getByRole('button', { name: 'Save' }));

      await waitFor(() => expect(held.close).toHaveBeenCalledTimes(1));
      expect(sent().map((change) => change.name)).toEqual(['set_description']);
    });
  });

  describe('status, priority and due date are one line at a desk', () => {
    const theLine = () => screen.getByRole('group', { name: 'Fields' });

    it.each([
      { situation: 'docked', presentation: 'docked' as const },
      { situation: 'modal', presentation: 'centered' as const },
    ])('has the Status chip, three flags and the Due chips on one line, $situation', async ({ presentation }) => {
      held.itemFormPresentation = presentation;
      await theForm();

      const line = within(theLine());
      expect(line.getByTitle('Status')).toBeVisible();
      expect(line.getAllByRole('button', { name: /priority$/ })).toHaveLength(3);
      expect(line.getAllByRole('button', { name: /^(Today|Tmrw|\+7d|Pick a due date)$/ })).toHaveLength(4);
      // The labelled columns are gone.
      expect(screen.queryByText('Priority')).toBeNull();
      expect(screen.queryByLabelText('Status')).toBeNull();
    });

    it('clears the priority when the lit flag is pressed again', async () => {
      const user = await theForm(anItem({ priority: 'high' }));

      await user.click(priorityFlag('High'));

      expect(priorityFlag('High')).toHaveAttribute('aria-pressed', 'false');
    });

    it('shows a day that is none of the three on the date button, with a way to clear it', async () => {
      const user = await theForm(anItem({ dueDate: '2031-03-04' }));

      expect(screen.getByRole('button', { name: /^Due / })).toBeVisible();
      await user.click(screen.getByRole('button', { name: 'Clear the due date' }));

      expect(screen.queryByRole('button', { name: 'Clear the due date' })).toBeNull();
    });

    it('writes nothing in the modal when a change on the line is cancelled', async () => {
      const user = await theForm();

      await user.click(priorityFlag('High'));
      await user.click(screen.getByRole('button', { name: 'Today' }));
      await pickStatus(user, 'Done');
      await user.click(screen.getByRole('button', { name: 'Cancel' }));

      expect(held.send).not.toHaveBeenCalled();
      expect(held.close).toHaveBeenCalled();
    });

    it('sends the line’s changes on Save with the other changed fields, in the modal', async () => {
      const user = await theForm();

      await user.type(titleBox(), ' now');
      await user.click(priorityFlag('High'));
      await user.click(screen.getByRole('button', { name: 'Today' }));
      await user.click(screen.getByRole('button', { name: 'Save' }));

      await waitFor(() => expect(held.close).toHaveBeenCalledTimes(1));
      expect(sent().map((change) => change.name)).toEqual(['set_title', 'set_priority', 'set_due_date']);
    });
  });

  describe('the form names no type, though the account has some, and changes the status the way it changes priority', () => {
    it('draws no Type field', async () => {
      await theForm(anItem());

      expect(screen.queryByLabelText('Type')).toBeNull();
      expect(screen.queryByRole('option', { name: 'Idea' })).toBeNull();
      expect(priorityFlag('High')).toBeVisible();
    });

    describe('the status', () => {
      it.each([
        { situation: 'a to do item', over: {}, shown: 'To do' },
        { situation: 'an item in progress', over: { startedAt: '2026-09-01T08:00:00.000Z' }, shown: 'In progress' },
        { situation: 'a finished item', over: { completedAt: '2026-09-01T08:00:00.000Z' }, shown: 'Done' },
        { situation: 'an item waiting for a reply, whose status stays To do', over: { waitingSince: '2026-09-01T08:00:00.000Z' }, shown: 'To do' },
      ])('shows the one $situation is, among To do, In progress and Done in that order', async ({ over, shown }) => {
        await theForm(anItem(over));

        expect(statusChip()).toHaveTextContent(shown);
        await userEvent.setup().click(statusChip());
        expect((await screen.findAllByRole('menuitemradio')).map((option) => option.textContent?.replace('✓', ''))).toEqual([
          'To do',
          'In progress',
          'Done',
        ]);
      });

      it('sends a finish, alone, on Save', async () => {
        const user = await theForm();

        await pickStatus(user, 'Done');
        await user.click(screen.getByRole('button', { name: 'Save' }));

        await waitFor(() => expect(held.close).toHaveBeenCalledTimes(1));
        expect(sent().map((change) => change.name)).toEqual(['set_done']);
        expect(sent()[0]).toMatchObject({ payload: { done: true } });
      });

      it('sends a start, alone, for In progress, and nothing until Save', async () => {
        const user = await theForm();

        await pickStatus(user, 'In progress');
        expect(held.send).not.toHaveBeenCalled();
        await user.click(screen.getByRole('button', { name: 'Save' }));

        await waitFor(() => expect(held.close).toHaveBeenCalledTimes(1));
        expect(sent().map((change) => change.name)).toEqual(['set_started']);
        expect(sent()[0]).toMatchObject({ payload: { started: true } });
      });

      it('reopens, then starts, a finished item that never was, set to In progress', async () => {
        const user = await theForm(anItem({ completedAt: '2026-09-01T08:00:00.000Z' }));

        await pickStatus(user, 'In progress');
        await user.click(screen.getByRole('button', { name: 'Save' }));

        await waitFor(() => expect(held.close).toHaveBeenCalledTimes(1));
        expect(sent().map((change) => change.name)).toEqual(['set_done', 'set_started']);
        expect(sent()[0]).toMatchObject({ payload: { done: false } });
        expect(sent()[1]).toMatchObject({ payload: { started: true } });
      });

      it('sends the way back for a finished item set to To do', async () => {
        const user = await theForm(anItem({ completedAt: '2026-09-01T08:00:00.000Z' }));

        await pickStatus(user, 'To do');
        await user.click(screen.getByRole('button', { name: 'Save' }));

        await waitFor(() => expect(held.close).toHaveBeenCalledTimes(1));
        expect(sent().map((change) => change.name)).toEqual(['set_done']);
        expect(sent()[0]).toMatchObject({ payload: { done: false } });
      });
    });

    // "Item status: a closed Item's ending shows nowhere but a hidden All items column" (issue 2135).
    describe('every place the form names the Item’s status says how a closed Item ended', () => {
      const CANCELLED = '018f0000-0000-7000-8000-0000000000c1';
      const closedAsCancelled = () => {
        held.panels = [{ ...aPanelNamed('p-jobs', 'Interviews'), stageListId: 'list-jobs' }];
        held.filings = [{ panelId: 'p-jobs', itemId: 'item-1', position: 0 }];
        held.stageLists = [
          { id: 'list-jobs', stages: [{ id: '018f0000-0000-7000-8000-0000000000a2', name: 'Interview', deleted: false }], endings: [{ id: CANCELLED, name: 'Cancelled', deleted: false }] },
        ];
        return anItem({ startedAt: '2026-11-03T08:00:00.000Z', completedAt: '2026-11-04T08:00:00.000Z', endingId: CANCELLED, stageId: '018f0000-0000-7000-8000-0000000000a2' });
      };

      it('the form’s Status line says Cancelled, never the stage it left from', async () => {
        await theForm(closedAsCancelled());

        expect(statusChip()).toHaveTextContent('Cancelled');
      });

      it('the form’s Status chip says Cancelled when docked', async () => {
        held.itemFormPresentation = 'docked';
        await theForm(closedAsCancelled());

        expect(statusChip()).toHaveTextContent('Cancelled');
      });

      it('the form’s Status chip on a phone page says Cancelled', async () => {
        await atWidth(390, async () => {
          await thePhonePage(closedAsCancelled());

          expect(await screen.findByRole('button', { name: 'Cancelled' })).toBeVisible();
        });
      });

      it('the form’s expanded header says Cancelled', async () => {
        const user = await theForm(closedAsCancelled());

        await user.click(await screen.findByRole('button', { name: 'Expand' }));

        expect(await screen.findByTestId('expanded-header')).toHaveTextContent('Cancelled');
      });
    });

    /** "Board view: an Item's step in a process can't be recorded" (issue 1895). */
    describe('Status offers the stages of the Panels the Item is filed on, and the stage chosen is the one written', () => {
      const SCREENING = '018f0000-0000-7000-8000-0000000000a1';
      const INTERVIEW = '018f0000-0000-7000-8000-0000000000a2';
      const filedOnJobSearch = () => {
        held.panels = [{ ...aPanelNamed('p-jobs', 'Job search'), stageListId: 'list-jobs' }];
        held.filings = [{ panelId: 'p-jobs', itemId: 'item-1', position: 0 }];
        held.stageLists = [
          { id: 'list-jobs', stages: [{ id: SCREENING, name: 'Screening', deleted: false }, { id: INTERVIEW, name: 'Interview', deleted: false }] },
        ];
      };

      it('names the stage it is at, and offers To do, the stages and Done', async () => {
        filedOnJobSearch();
        await theForm(anItem({ startedAt: '2026-11-03T08:00:00.000Z', stageId: INTERVIEW }));

        expect(statusChip()).toHaveTextContent('Interview');
        await userEvent.setup().click(statusChip());
        expect((await screen.findAllByRole('menuitemradio')).map((option) => option.textContent?.replace('✓', ''))).toEqual([
          'To do',
          'Screening',
          'Interview',
          'Done',
        ]);
        expect(screen.getByRole('menuitemradio', { name: 'Interview' })).toHaveAttribute('aria-checked', 'true');
      });

      it('sends a start at the stage chosen on Save', async () => {
        filedOnJobSearch();
        const user = await theForm();

        await pickStatus(user, 'Screening');
        await user.click(screen.getByRole('button', { name: 'Save' }));

        await waitFor(() => expect(held.close).toHaveBeenCalledTimes(1));
        expect(sent().map((change) => change.name)).toEqual(['set_started']);
        expect(sent()[0]).toMatchObject({ payload: { started: true, stageId: SCREENING } });
      });

      it('on a phone, the Status chip names the stage', async () => {
        filedOnJobSearch();
        await atWidth(390, async () => {
          await thePhonePage(anItem({ startedAt: '2026-11-03T08:00:00.000Z', stageId: INTERVIEW }));

          expect(await screen.findByRole('button', { name: 'Interview' })).toBeVisible();
        });
      });
    });

    /** "Endings: closing an Item records nothing about how it ended" (issue 1956). */
    describe('endings stand in place of Done where the Panels the Item is filed on offer them', () => {
      const INTERVIEW = '018f0000-0000-7000-8000-0000000000a2';
      const REJECTED = '018f0000-0000-7000-8000-0000000000e1';
      const WITHDREW = '018f0000-0000-7000-8000-0000000000e2';
      const filedOnInterviews = () => {
        held.panels = [{ ...aPanelNamed('p-jobs', 'Interviews'), stageListId: 'list-jobs' }];
        held.filings = [{ panelId: 'p-jobs', itemId: 'item-1', position: 0 }];
        held.stageLists = [
          {
            id: 'list-jobs',
            stages: [{ id: INTERVIEW, name: 'Interviewing', deleted: false }],
            endings: [{ id: REJECTED, name: 'Rejected', deleted: false }, { id: WITHDREW, name: 'Withdrew', deleted: false }],
          },
        ];
      };

      it('lists the endings in place of Done in Status', async () => {
        filedOnInterviews();
        const user = await theForm();

        await user.click(statusChip());

        expect((await screen.findAllByRole('menuitemradio')).map((option) => option.textContent?.replace('✓', ''))).toEqual([
          'To do',
          'Interviewing',
          'Rejected',
          'Withdrew',
        ]);
      });

      it('an Item closed plain ticks none of the endings, and choosing one keeps it closed with that ending', async () => {
        filedOnInterviews();
        const user = await theForm(anItem({ completedAt: '2026-11-04T08:00:00.000Z' }));

        await user.click(statusChip());
        const options = await screen.findAllByRole('menuitemradio');
        expect(options.filter((option) => option.getAttribute('aria-checked') === 'true')).toEqual([]);
        await user.click(screen.getByRole('menuitemradio', { name: 'Rejected' }));
        await user.click(screen.getByRole('button', { name: 'Save' }));

        await waitFor(() => expect(held.close).toHaveBeenCalledTimes(1));
        expect(sent().map((change) => change.name)).toEqual(['set_done']);
        expect(sent()[0]).toMatchObject({ payload: { done: true, endingId: REJECTED } });
      });

      it('picking an ending in Status skips the question', async () => {
        filedOnInterviews();
        const user = await theForm();

        await pickStatus(user, 'Withdrew');

        expect(screen.queryByRole('dialog', { name: 'How did it end?' })).toBeNull();
        await user.click(screen.getByRole('button', { name: 'Save' }));
        await waitFor(() => expect(held.close).toHaveBeenCalledTimes(1));
        expect(sent()[0]).toMatchObject({ payload: { done: true, endingId: WITHDREW } });
      });

      it('undoing a close with an ending names the run it ended, as plain Done does', async () => {
        const RUN = '018f0000-0000-7000-8000-000000000071';
        held.agentRuns = [{ id: RUN, itemId: 'item-1' }];
        filedOnInterviews();
        held.itemFormPresentation = 'docked';
        const user = await theForm(anItem(), [], true);

        await pickStatus(user, 'Withdrew');
        await waitFor(() => expect(sent()[0]).toMatchObject({ payload: { done: true, endingId: WITHDREW } }));
        const undo = await screen.findByText('Undo');
        held.send.mockClear();
        fireEvent.click(undo);

        await waitFor(() => expect(sent()[0]).toMatchObject({ name: 'set_done', payload: { done: false, reopensRunId: RUN } }));
      });
    });

    /**
     * "Set an Item Waiting for reply, and wait again after chasing" (issue
     * 1463): the form asks how long from its chip, ends the wait from its pill, shows the
     * status and the due date the wait gives, and writes them as one change by
     * its usual rule. The day arithmetic is the server's (`waiting-for-reply.test.ts`).
     */
    describe('waiting for a reply', () => {
      const theLine = () => screen.getByRole('group', { name: 'Fields' });
      const dueIn = (days: number) => daysOnFrom(dayOf(new Date()), days);

      it('Wait for reply… on the line asks how long, and Save sends that one wait alone', async () => {
        const user = await theForm(anItem({ dueDate: '2099-01-01' }));

        await pickWait(user);
        await screen.findByLabelText('Days to wait');
        await user.click(screen.getByRole('button', { name: '7 days' }));
        expect(statusChip()).toHaveTextContent('To do');
        expect(held.send).not.toHaveBeenCalled();
        await user.click(screen.getByRole('button', { name: 'Save' }));

        await waitFor(() => expect(held.close).toHaveBeenCalledTimes(1));
        expect(sent()).toEqual([
          { name: 'wait_for_reply', payload: expect.objectContaining({ itemId: anItem().id, days: 7 }) },
        ]);
      });

      it('reopens a finished Item, then waits, from Wait for reply… on the line', async () => {
        const user = await theForm(anItem({ completedAt: '2026-09-01T08:00:00.000Z' }));

        await user.click(within(theLine()).getByRole('button', { name: 'Wait for reply…' }));
        await screen.findByLabelText('Days to wait');
        await user.keyboard('{Enter}');
        await user.click(screen.getByRole('button', { name: 'Save' }));

        await waitFor(() => expect(held.close).toHaveBeenCalledTimes(1));
        expect(sent().map((change) => change.name)).toEqual(['set_done', 'wait_for_reply']);
        expect(sent()[1]).toMatchObject({ payload: { days: 3 } });
      });

      it('a waiting Item offers Wait again… from its pill, and a date typed after the wait is sent after it', async () => {
        const user = await theForm(anItem({ waitingSince: '2026-09-01T08:00:00.000Z', dueDate: '2026-09-04' }));

        expect(within(theLine()).getByText(/^Waiting since/)).toBeVisible();
        expect(within(theLine()).queryByRole('button', { name: 'Wait for reply…' })).toBeNull();
        await fromThePill(user, 'Wait again…');
        await user.click(await screen.findByRole('button', { name: '14 days' }));
        await user.click(within(theLine()).getByRole('button', { name: 'Tmrw' }));
        await user.click(screen.getByRole('button', { name: 'Save' }));

        await waitFor(() => expect(held.close).toHaveBeenCalledTimes(1));
        expect(sent().map((change) => change.name)).toEqual(['wait_for_reply', 'set_due_date']);
        expect(sent()[0]).toMatchObject({ payload: { days: 14 } });
        expect(sent()[1]).toMatchObject({ payload: { dueDate: dueIn(1) } });
      });

      it('a status chosen beside a wait is sent beside it: the status leaves the wait alone', async () => {
        const user = await theForm();

        await user.click(within(theLine()).getByRole('button', { name: 'Wait for reply…' }));
        await user.click(await screen.findByRole('button', { name: '3 days' }));
        await pickStatus(user, 'In progress');
        await user.click(screen.getByRole('button', { name: 'Save' }));

        await waitFor(() => expect(held.close).toHaveBeenCalledTimes(1));
        expect(sent().map((change) => change.name)).toEqual(['wait_for_reply', 'set_started']);
      });

      it.each([
        { situation: 'centred, not docked', presentation: 'centered' },
        { situation: 'docked', presentation: 'docked' },
      ] as const)('Stop waiting from the pill ends the wait at once, due the reply delay from today, its status kept, $situation', async ({ presentation }) => {
        held.itemFormPresentation = presentation;
        held.replyDays = 2;
        const user = await theForm(anItem({ startedAt: '2026-09-01T07:00:00.000Z', waitingSince: '2026-09-01T08:00:00.000Z', dueDate: '2026-09-04' }));
        expect(within(theLine()).getByText(/^Waiting since/)).toBeVisible();

        await fromThePill(user, 'Stop waiting');

        await waitFor(() => expect(sent().map((change) => change.name)).toEqual(['stop_waiting']));
        expect(sent()[0]).toMatchObject({ payload: { itemId: anItem().id, replyDays: 2, timeZone: expect.any(String) } });
        expect(screen.getByLabelText('Due date')).toHaveValue(dueIn(2));
        expect(statusChip()).toHaveTextContent('In progress');
        expect(within(theLine()).queryByText(/^Waiting since/)).toBeNull();
        // The chip is back where the pill was.
        expect(within(theLine()).getByRole('button', { name: 'Wait for reply…' })).toBeVisible();
      });

      it('puts the wait and the old due date back when Stop waiting is refused', async () => {
        held.send.mockImplementation(() => Promise.reject(new Error('That item is locked.')));
        const user = await theForm(anItem({ waitingSince: '2026-09-01T08:00:00.000Z', dueDate: '2026-09-04' }));

        await fromThePill(user, 'Stop waiting');

        expect(await screen.findByText('That item is locked.')).toBeVisible();
        expect(within(theLine()).getByText(/^Waiting since/)).toBeVisible();
        expect(screen.getByLabelText('Due date')).toHaveValue('2026-09-04');
      });

      it('shows the pill and no Wait for reply… chip while the Item waits, and the chip and no pill otherwise', async () => {
        await theForm(anItem({ waitingSince: '2026-09-01T08:00:00.000Z' }));
        expect(within(theLine()).getByRole('button', { name: /^Waiting since/ })).toBeVisible();
        expect(within(theLine()).queryByRole('button', { name: 'Wait for reply…' })).toBeNull();
        cleanup();

        await theForm();
        expect(within(theLine()).getByRole('button', { name: 'Wait for reply…' })).toBeVisible();
        expect(within(theLine()).queryByRole('button', { name: /^Waiting since/ })).toBeNull();
      });

      it('offers no pill on a finished Item that kept its wait', async () => {
        await theForm(anItem({ completedAt: '2026-09-02T07:00:00.000Z', waitingSince: '2026-09-01T08:00:00.000Z' }));

        expect(within(theLine()).queryByText(/^Waiting since/)).toBeNull();
        expect(screen.queryByRole('menuitem', { name: 'Stop waiting' })).toBeNull();
      });

      it.each([
        { situation: 'a waiting Item', over: { waitingSince: '2026-09-01T08:00:00.000Z' } },
        { situation: 'an Item that is not waiting', over: {} },
        { situation: 'a finished Item that kept its wait', over: { completedAt: '2026-09-02T07:00:00.000Z', waitingSince: '2026-09-01T08:00:00.000Z' } },
      ])('the Status menu of $situation lists statuses and nothing about the wait', async ({ over }) => {
        const user = await theForm(anItem(over));

        expect(await theStatusMenuEntries(user)).toEqual(['To do', 'In progress', 'Done']);
      });

      it('is written at once when docked', async () => {
        held.itemFormPresentation = 'docked';
        const user = await theForm();

        await pickWait(user);
        await user.click(await screen.findByRole('button', { name: '3 days' }));

        await waitFor(() => expect(sent().map((change) => change.name)).toEqual(['wait_for_reply']));
      });

      it('a wait refused when docked leaves standing a due date chosen while it was on its way', async () => {
        held.itemFormPresentation = 'docked';
        const user = await theForm(anItem({ dueDate: '2099-01-01' }), [], true);
        let refuse: (error: Error) => void = () => {};
        held.send.mockImplementation(((change: { name: string }) =>
          change.name === 'wait_for_reply'
            ? new Promise((_, reject) => (refuse = reject))
            : Promise.resolve({ ok: true as const, applied: true })) as never);

        await pickWait(user);
        await user.click(await screen.findByRole('button', { name: '3 days' }));
        await user.click(within(theLine()).getByRole('button', { name: 'Tmrw' }));
        await waitFor(() => expect(sent().map((change) => change.name)).toContain('wait_for_reply'));
        await act(async () => refuse(new Error('Refused.')));

        await waitFor(() => expect(statusChip()).toHaveTextContent('To do'));
        await waitFor(() => expect(sent().map((change) => change.name)).toEqual(['wait_for_reply', 'set_due_date']));
        expect(within(theLine()).getByRole('button', { name: 'Tmrw' })).toHaveAttribute('aria-pressed', 'true');
      });

      it('a wait refused on Save goes back to the status and due date the Item has, and is not sent again', async () => {
        const user = await theForm(anItem({ dueDate: '2099-01-01' }));
        held.send.mockRejectedValueOnce(new Error('Cockpit does not know the time zone this device is in.'));

        await pickWait(user);
        await user.click(await screen.findByRole('button', { name: '3 days' }));
        await user.click(screen.getByRole('button', { name: 'Save' }));

        await waitFor(() => expect(screen.getByRole('alert')).toHaveTextContent(/wait for a reply was not set/));
        expect(statusChip()).toHaveTextContent('To do');
        held.send.mockClear();
        await user.click(screen.getByRole('button', { name: 'Save' }));

        await waitFor(() => expect(held.close).toHaveBeenCalledTimes(1));
        expect(sent()).toEqual([]);
      });
    });

    describe('the wait on a phone', () => {
      const waiting = { waitingSince: '2026-09-01T08:00:00.000Z', dueDate: '2026-09-04' };

      it('a waiting Item draws the pill among the chips behind More… and no Wait for reply… chip, and Stop waiting ends the wait at once', async () => {
        await atWidth(390, async () => {
          const user = await thePhonePage(anItem(waiting));
          await user.click(screen.getByRole('button', { name: 'More…' }));

          expect(screen.getByRole('button', { name: /^Waiting since/ })).toBeVisible();
          expect(screen.queryByRole('button', { name: 'Wait for reply…' })).toBeNull();
          expect(screen.getByRole('button', { name: 'To do' })).not.toHaveTextContent(/waiting since/i);

          await fromThePill(user, 'Stop waiting');

          await waitFor(() => expect(sent().map((change) => change.name)).toEqual(['stop_waiting']));
          expect(screen.queryByRole('button', { name: /^Waiting since/ })).toBeNull();
          expect(screen.getByRole('button', { name: 'Wait for reply…' })).toBeVisible();
        });
      });

      it('an Item that is not waiting draws the Wait for reply… chip behind More… and no pill', async () => {
        await atWidth(390, async () => {
          const user = await thePhonePage();
          expect(screen.queryByRole('button', { name: 'Wait for reply…' })).toBeNull();
          await user.click(screen.getByRole('button', { name: 'More…' }));

          expect(screen.getByRole('button', { name: 'Wait for reply…' })).toBeVisible();
          expect(screen.queryByRole('button', { name: /^Waiting since/ })).toBeNull();
        });
      });

      it('the status menu lists statuses and nothing about the wait', async () => {
        await atWidth(390, async () => {
          const user = await thePhonePage(anItem(waiting));

          await user.click(screen.getByRole('button', { name: 'To do' }));
          const menu = await screen.findByRole('menu');
          expect(entriesOf(menu)).toEqual(['To do', 'In progress', 'Done']);
        });
      });

      it('ends the wait from the pill, written at once with the reply delay and the device’s zone, and leaves nothing to save', async () => {
        held.replyDays = 4;
        await atWidth(390, async () => {
          const user = await thePhonePage(anItem(waiting));

          await fromThePill(user, 'Stop waiting');

          await waitFor(() => expect(sent().map((change) => change.name)).toEqual(['stop_waiting']));
          expect(sent()[0]).toMatchObject({ payload: { replyDays: 4, timeZone: expect.any(String) } });
          expect(screen.queryByRole('button', { name: 'Save' })).toBeNull();
          expect(screen.getByRole('button', { name: 'Close' })).toBeVisible();
        });
      });

      it('asks again from the pill, held as a change until Save', async () => {
        await atWidth(390, async () => {
          const user = await thePhonePage(anItem(waiting));

          await fromThePill(user, 'Wait again…');
          await user.click(await screen.findByRole('button', { name: '7 days' }));

          expect(screen.getByText('1 change')).toBeVisible();
          expect(held.send).not.toHaveBeenCalled();
          await user.click(screen.getByRole('button', { name: 'Save' }));

          await waitFor(() => expect(sent().map((change) => change.name)).toEqual(['wait_for_reply']));
          expect(sent()[0]).toMatchObject({ payload: { itemId: anItem().id, days: 7 } });
        });
      });

      it('a finished Item that kept its wait shows no pill', async () => {
        await atWidth(390, async () => {
          const user = await thePhonePage(anItem({ ...waiting, completedAt: '2026-09-02T07:00:00.000Z' }));
          await user.click(screen.getByRole('button', { name: 'More…' }));

          expect(screen.queryByRole('button', { name: /^Waiting since/ })).toBeNull();
        });
      });
    });

    describe('a refusal of one of them', () => {
      it('leaves the form open, names the refusal, and moves the baseline for the one that landed', async () => {
        const user = await theForm(anItem());
        held.send
          .mockResolvedValueOnce({ ok: true as const, applied: true })
          .mockRejectedValueOnce(new Error('Too many requests'));

        await user.type(descriptionBox(), 'Notes');
        await user.click(priorityFlag('High'));
        await user.click(screen.getByRole('button', { name: 'Save' }));

        await waitFor(() => expect(screen.getByRole('alert')).toHaveTextContent(/Too many requests/));
        expect(held.close).not.toHaveBeenCalled();

        held.send.mockClear();
        await user.click(screen.getByRole('button', { name: 'Save' }));

        await waitFor(() => expect(held.close).toHaveBeenCalledTimes(1));
        expect(sent().map((change) => change.name)).toEqual(['set_priority']);
      });

      it('refuses, saying the item changed elsewhere, and keeps the form open', async () => {
        const user = await theForm(anItem());
        held.send.mockResolvedValueOnce({ ok: true as const, applied: false });

        await user.click(priorityFlag('High'));
        await user.click(screen.getByRole('button', { name: 'Save' }));

        await waitFor(() => expect(screen.getByRole('alert')).toHaveTextContent(/changed somewhere else/));
        expect(held.close).not.toHaveBeenCalled();
      });
    });
  });

  describe('Details names no Shown on, and On panels lists the Panels the Item is filed on', () => {
    const aPanelOn = (id: string, name: string, kind: Panel['kind'] = 'items'): Panel =>
      ({ id, tenantId: 't', dashboardId: 'd1', name, kind, neverPropose: false, filter: null, sort: null }) as Panel;
    const FALCON = aPanelOn('p-falcon', 'Falcon');
    const ATLAS = aPanelOn('p-atlas', 'Atlas');
    const onPanels = () => within(screen.getByRole('group', { name: 'On panels' }));
    /** The field is fetched behind the form, like the editor. */
    const theForm = async (...args: Parameters<typeof theFormOpened>) => {
      const user = await theFormOpened(...args);
      await screen.findByRole('group', { name: 'On panels' });
      return user;
    };
    const lastSent = (at: number) => (held.send.mock.calls as unknown as [{ payload: unknown }][])[at]![0];
    const filedOn = (...panelIds: string[]) => {
      held.dashboards = [{ id: 'd1', name: 'Work' }];
      held.panels = [FALCON, ATLAS, aPanelOn('p-due', 'Due soon', 'filter')];
      held.filings = panelIds.map((panelId, position) => ({ panelId, itemId: 'item-1', position }));
    };
    const search = async (user: ReturnType<typeof userEvent.setup>, typed: string) => {
      await user.click(screen.getByLabelText('Find a Panel to file on'));
      const box = await screen.findByRole('searchbox', { name: 'Find a Panel to file on' });
      await user.type(box, typed);
      return box;
    };
    const dockedForm = async () => {
      held.itemFormPresentation = 'docked';
      return theForm(anItem(), [], true);
    };
    const pick = async (user: ReturnType<typeof userEvent.setup>, typed: string, name: RegExp) => {
      await search(user, typed);
      await user.click(await screen.findByRole('button', { name }));
    };

    it('lists both Panels it is filed on, each with a ✕, and leaves out a Filter that shows it', async () => {
      filedOn('p-falcon', 'p-atlas', 'p-due');
      await theForm();

      expect(onPanels().getByText('Falcon')).toBeVisible();
      expect(onPanels().getByText('Atlas')).toBeVisible();
      expect(onPanels().getByRole('button', { name: 'Remove from Falcon' })).toBeVisible();
      expect(onPanels().queryByText('Due soon')).toBeNull();
    });

    it('is empty for an Item in the Inbox', async () => {
      await theForm();

      expect(onPanels().queryAllByRole('button')).toHaveLength(0);
      expect(screen.getByPlaceholderText('Inbox — or find a Panel…')).toBeVisible();
    });

    it('follows the Item being filed elsewhere from another tab', async () => {
      filedOn('p-falcon');
      await theForm();
      expect(onPanels().queryByText('Atlas')).toBeNull();

      // The snapshot is re-read when another tab files the Item, so the list is drawn from the new copy.
      held.filings = [...held.filings, { panelId: 'p-atlas', itemId: 'item-1', position: 0 }];
      cleanup();
      await theForm();

      expect(onPanels().getByText('Atlas')).toBeVisible();
    });

    it('has no Shown on among the Details', async () => {
      filedOn('p-falcon');
      const user = await theForm();

      await user.click(screen.getByRole('tab', { name: 'Details' }));

      expect(screen.getByText('Last changed')).toBeVisible();
      expect(screen.queryByText('Shown on')).toBeNull();
    });

    it('offers the Panels of its Workspace it is not on, never a Filter', async () => {
      filedOn('p-falcon');
      const user = await theForm();

      await search(user, 'a');

      const offered = within(await screen.findByRole('list', { name: 'Panels to file on' }));
      expect(offered.getByRole('button', { name: /Atlas/ })).toBeVisible();
      expect(offered.queryByRole('button', { name: /Falcon/ })).toBeNull();
      expect(offered.queryByText('Due soon')).toBeNull();
    });

    it('closes the list once a Panel is picked, leaving the cursor on Add another Panel…, and a letter opens it again', async () => {
      filedOn('p-falcon');
      const user = await theForm();

      await pick(user, 'atl', /Atlas/);

      expect(screen.queryByRole('list', { name: 'Panels to file on' })).toBeNull();
      const field = screen.getByLabelText('Find a Panel to file on');
      expect(field).toHaveAttribute('placeholder', 'Add another Panel…');
      expect(field).toHaveFocus();
      await user.keyboard('f');
      expect(await screen.findByRole('searchbox', { name: 'Find a Panel to file on' })).toHaveValue('f');
    });

    describe('docked, each change is written at once and offered back', () => {
      it('files the Item on a Panel the moment it is picked, and Undo takes it off', async () => {
        filedOn('p-falcon');
        const user = await dockedForm();

        await pick(user, 'atl', /Atlas/);

        await waitFor(() => expect(sent().map((change) => change.name)).toEqual(['add_item_to_panel']));
        expect(lastSent(0)).toMatchObject({
          payload: { itemId: 'item-1', panelId: 'p-atlas', order: ['item-1'] },
        });
        held.send.mockClear();
        await user.click(await screen.findByText('Undo'));
        await waitFor(() => expect(sent().map((change) => change.name)).toEqual(['remove_item_from_panel']));
      });

      it('takes the Item off its last Panel with the ✕, back in the Inbox, and Undo puts it back', async () => {
        filedOn('p-falcon');
        const user = await dockedForm();

        await user.click(onPanels().getByRole('button', { name: 'Remove from Falcon' }));

        await waitFor(() => expect(sent().map((change) => change.name)).toEqual(['remove_item_from_panel']));
        expect(lastSent(0)).toMatchObject({ payload: { itemId: 'item-1', panelId: 'p-falcon' } });
        held.send.mockClear();
        await user.click(await screen.findByText('Undo'));
        await waitFor(() => expect(sent().map((change) => change.name)).toEqual(['add_item_to_panel']));
        expect(lastSent(0)).toMatchObject({ payload: { panelId: 'p-falcon', order: ['item-1'] } });
      });

      it('names the Panel it could not be filed on, and offers no Undo', async () => {
        filedOn();
        const user = await dockedForm();
        held.send.mockImplementation(() => Promise.reject(new Error('That Panel is gone.')));

        await pick(user, 'atl', /Atlas/);

        expect(await screen.findByText(/not filed on “Atlas”.*That Panel is gone\./)).toBeVisible();
        expect(screen.queryByText('Undo')).toBeNull();
      });
    });

    it('lets a Panel the Dock switch could not file be taken off again', async () => {
      filedOn();
      const user = await theForm();
      held.send.mockImplementation(((change: { name: string }) =>
        change.name === 'add_item_to_panel'
          ? Promise.reject(new Error('That Panel is gone.'))
          : Promise.resolve({ ok: true as const, applied: true })) as never);

      await pick(user, 'atl', /Atlas/);
      await user.click(screen.getByRole('button', { name: 'Dock' }));
      expect(await screen.findByText(/not filed on “Atlas”/)).toBeVisible();

      await user.click(onPanels().getByRole('button', { name: 'Remove from Atlas' }));
      expect(onPanels().queryByText('Atlas')).toBeNull();
    });

    describe('in the modal, a change waits for Save like every other field', () => {
      it('writes nothing for a Panel added and then Cancel', async () => {
        filedOn();
        const user = await theForm();

        await pick(user, 'atl', /Atlas/);
        expect(onPanels().getByText('Atlas')).toBeVisible();
        await user.click(screen.getByRole('button', { name: 'Cancel' }));

        expect(held.send).not.toHaveBeenCalled();
        expect(held.close).toHaveBeenCalled();
      });

      it('counts a Panel held for Save as a change only Save would write, for the assistant to ask about', async () => {
        filedOn();
        const user = await theForm();
        const holds = () => (held.reportUnsaved.mock.calls.findLast(([read]) => read !== null)![0] as () => boolean)();
        expect(holds()).toBe(false);

        await pick(user, 'atl', /Atlas/);
        expect(holds()).toBe(true);

        await user.click(onPanels().getByRole('button', { name: 'Remove from Atlas' }));
        expect(holds()).toBe(false);
      });

      it('writes the title edit and then the Panel on Save', async () => {
        filedOn();
        const user = await theForm();

        await user.type(titleBox(), ' now');
        await pick(user, 'atl', /Atlas/);
        expect(held.send).not.toHaveBeenCalled();
        await user.click(screen.getByRole('button', { name: 'Save' }));

        await waitFor(() => expect(held.close).toHaveBeenCalledTimes(1));
        expect(sent().map((change) => change.name)).toEqual(['set_title', 'add_item_to_panel']);
      });

      it('files on the new Panel before it takes the Item off the old one', async () => {
        filedOn('p-falcon');
        const user = await theForm();

        await user.click(onPanels().getByRole('button', { name: 'Remove from Falcon' }));
        await pick(user, 'atl', /Atlas/);
        await user.click(screen.getByRole('button', { name: 'Save' }));

        await waitFor(() => expect(held.close).toHaveBeenCalledTimes(1));
        expect(sent().map((change) => change.name)).toEqual(['add_item_to_panel', 'remove_item_from_panel']);
      });

      it('keeps the saved title and names the Panel that was refused', async () => {
        filedOn();
        const user = await theForm();
        held.send.mockImplementation(((change: { name: string }) =>
          change.name === 'add_item_to_panel'
            ? Promise.reject(new Error('That Panel is gone.'))
            : Promise.resolve({ ok: true as const, applied: true })) as never);

        await user.type(titleBox(), ' now');
        await pick(user, 'atl', /Atlas/);
        await user.click(screen.getByRole('button', { name: 'Save' }));

        expect(await screen.findByText(/not filed on “Atlas”.*That Panel is gone\./)).toBeVisible();
        expect(held.close).not.toHaveBeenCalled();
        expect(sent().map((change) => change.name)).toEqual(['set_title', 'add_item_to_panel']);
        // A second Save sends the Panel again and the title never again.
        held.send.mockClear();
        held.send.mockImplementation(() => Promise.resolve({ ok: true as const, applied: true }));
        await user.click(screen.getByRole('button', { name: 'Save' }));
        await waitFor(() => expect(held.close).toHaveBeenCalledTimes(1));
        expect(sent().map((change) => change.name)).toEqual(['add_item_to_panel']);
      });

      it('leaves the earlier changes applied when a later one is refused', async () => {
        filedOn('p-falcon');
        const user = await theForm();
        held.send.mockImplementation(((change: { name: string }) =>
          change.name === 'remove_item_from_panel'
            ? Promise.reject(new Error('Nope.'))
            : Promise.resolve({ ok: true as const, applied: true })) as never);

        await pick(user, 'atl', /Atlas/);
        await user.click(onPanels().getByRole('button', { name: 'Remove from Falcon' }));
        await user.click(screen.getByRole('button', { name: 'Save' }));

        expect(await screen.findByText(/not taken off “Falcon”.*Nope\./)).toBeVisible();
        expect(sent().map((change) => change.name)).toEqual(['add_item_to_panel', 'remove_item_from_panel']);
        expect(held.close).not.toHaveBeenCalled();
      });

      it('waits for Save on a phone too', async () => {
        const original = window.innerWidth;
        Object.defineProperty(window, 'innerWidth', { configurable: true, value: 390 });
        try {
          filedOn('p-falcon');
          const user = await thePhonePage();
          await screen.findByRole('group', { name: 'On panels' });

          await user.click(onPanels().getByRole('button', { name: 'Remove from Falcon' }));
          expect(held.send).not.toHaveBeenCalled();
          await user.click(screen.getByRole('button', { name: 'Save' }));

          await waitFor(() => expect(sent().map((change) => change.name)).toEqual(['remove_item_from_panel']));
          expect(await screen.findByRole('button', { name: 'Close' })).toBeVisible();
        } finally {
          Object.defineProperty(window, 'innerWidth', { configurable: true, value: original });
        }
      });
    });
  });

  describe('the form is the item the address names, and no other', () => {
    // Going from one item's form straight to another's - a pasted link, a step
    // through history - kept the first item's boxes, and Save then wrote its
    // text onto the second.
    it('starts again from the item now named', async () => {
      held.items = [anItem(), anItem({ id: 'item-2', title: 'Part 12', description: 'Its own' })];
      const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
      const { rerender } = render(
        <QueryClientProvider client={client}>
          <ItemForm />
        </QueryClientProvider>,
      );
      await screen.findByLabelText('Title');
      await theEditorHasArrived();
      expect(titleBox()).toHaveValue('Part 11');

      held.openItemId = 'item-2';
      rerender(
        <QueryClientProvider client={client}>
          <ItemForm />
        </QueryClientProvider>,
      );

      await waitFor(() => expect(titleBox()).toHaveValue('Part 12'));
      await theEditorHasArrived();
      expect(descriptionBox()).toHaveValue('Its own');
    });

    // The same swap, but for the size rather than the boxes: nothing here
    // ever calls Cancel or Save on the first item, which is exactly the path
    // a fix hung off either of those would miss a drag on.
    it('remembers a size dragged on the item it is swapped away from, not only on Cancel or Save', async () => {
      held.items = [anItem(), anItem({ id: 'item-2', title: 'Part 12', description: 'Its own' })];
      const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });

      // Stands in for the browser's own layout - a full `DOMRect` shape, since
      // the component reads `right`/`bottom` off it to recognise a press in
      // the handle's own corner.
      let rect = { width: 900, height: 700, top: 0, left: 0, right: 900, bottom: 700, x: 0, y: 0 };
      const measuring = vi
        .spyOn(HTMLElement.prototype, 'getBoundingClientRect')
        .mockImplementation(() => rect as DOMRect);

      // Restored even if an assertion below throws - left in place, the stub
      // would go on returning a fake rect for every element in every test
      // that runs after this one in the file.
      try {
        const { rerender } = render(
          <QueryClientProvider client={client}>
            <ItemForm />
          </QueryClientProvider>,
        );
        await screen.findByLabelText('Title');
        await theEditorHasArrived();

        // A press inside the handle's own corner, and the release that ends
        // it - the two checkpoints the component settles a drag between.
        fireEvent.mouseDown(screen.getByRole('dialog'), { clientX: 895, clientY: 695 });
        rect = { width: 500, height: 400, top: 0, left: 0, right: 500, bottom: 400, x: 0, y: 0 };
        fireEvent.mouseUp(window);

        held.openItemId = 'item-2';
        rerender(
          <QueryClientProvider client={client}>
            <ItemForm />
          </QueryClientProvider>,
        );

        await waitFor(() => expect(localStorage.getItem('cockpit.item-form-size')).not.toBeNull());
        expect(JSON.parse(localStorage.getItem('cockpit.item-form-size')!)).toEqual({
          width: 500,
          height: 400,
        });
        // Read back by the very form it was swapped into, not only written -
        // the write and this read are on either side of the same swap, so a
        // read landing before the write on a real commit would open item-2
        // at the old size and only catch up from its *next* open.
        await waitFor(() =>
          expect(screen.getByRole('dialog')).toHaveStyle({ width: '500px', height: '400px' }),
        );
      } finally {
        measuring.mockRestore();
      }
    });
  });

  describe('closing the form without saving changes nothing', () => {
    it.each([
      { situation: 'Cancel', close: async (user: ReturnType<typeof userEvent.setup>) => user.click(screen.getByRole('button', { name: 'Cancel' })) },
      { situation: 'Escape', close: async (user: ReturnType<typeof userEvent.setup>) => user.keyboard('{Escape}') },
    ])('$situation asks for nothing and leaves', async ({ close }) => {
      const user = await theForm();
      await user.type(descriptionBox(), 'Something typed and then abandoned');

      await close(user);

      expect(held.send).not.toHaveBeenCalled();
      expect(held.close).toHaveBeenCalledTimes(1);
    });
  });

  describe('on a phone, an Item’s form is a page of its own, saved from its header', () => {
    it.each([
      { situation: '390px wide', width: 390, presentation: 'centered', page: true },
      { situation: '767px wide', width: 767, presentation: 'centered', page: true },
      { situation: '768px wide', width: 768, presentation: 'centered', page: false },
      { situation: 'an account that docks the form, at 390px', width: 390, presentation: 'docked', page: true },
    ] as const)('$situation', async ({ width, presentation, page }) => {
      await atWidth(width, async () => {
        held.itemFormPresentation = presentation;
        if (width < 768) await thePhonePage();
        else await theForm();

        const present = (name: string) => screen.queryByRole('button', { name }) !== null;
        // A page says Close until something changes and has no Dock; the window has Cancel, Dock and its one Save.
        expect(present('Close')).toBe(page);
        expect(present('Cancel')).toBe(!page);
        expect(present('Dock') || present('Center')).toBe(!page);
        expect(screen.getByRole('dialog')).toHaveClass(page ? 'top-[var(--edge-top)]' : 'left-1/2');
        expect(screen.queryAllByRole('button', { name: 'Save' })).toHaveLength(page ? 0 : 1);
      });
    });
  });

  describe('on a phone, an Item opens editable in place, with nothing focused', () => {
    it('opens with Close in the header, no Save and no Edit, the title in a box with no cursor in it', async () => {
      await atWidth(390, async () => {
        await thePhonePage();

        expect(screen.getByRole('button', { name: 'Close' })).toBeVisible();
        expect(screen.queryByRole('button', { name: 'Save' })).toBeNull();
        expect(screen.queryByRole('button', { name: 'Edit' })).toBeNull();
        expect(titleBox()).toHaveValue('Part 11');
        expect(['INPUT', 'TEXTAREA']).not.toContain(document.activeElement?.tagName);
        expect(document.activeElement?.getAttribute('contenteditable')).not.toBe('true');
      });
    });

    it('marks the page for the rules that draw it without boxes', async () => {
      await atWidth(390, async () => {
        await thePhonePage();

        expect(screen.getByRole('dialog')).toHaveAttribute('data-item-page');
      });
    });

    it('at a desk, in a window, the title is still focused on opening', async () => {
      await atWidth(1024, async () => {
        await theForm();

        expect(titleBox()).toHaveFocus();
        expect(screen.getByRole('dialog')).not.toHaveAttribute('data-item-page');
      });
    });
  });

  describe('on a phone, the header counts what has changed', () => {
    it('says Cancel, “1 change” and Save once the title changes, and Close again once it is typed back', async () => {
      await atWidth(390, async () => {
        const user = await thePhonePage();

        await user.type(titleBox(), '!');
        expect(screen.getByRole('button', { name: 'Cancel' })).toBeVisible();
        expect(screen.getByText('1 change')).toBeVisible();
        expect(screen.getByRole('button', { name: 'Save' })).toBeVisible();
        expect(screen.queryByRole('button', { name: 'Close' })).toBeNull();

        await user.type(titleBox(), '{Backspace}');
        expect(screen.getByRole('button', { name: 'Close' })).toBeVisible();
        expect(screen.queryByRole('button', { name: 'Save' })).toBeNull();
      });
    });

    it('says “2 changes” for a title and a priority', async () => {
      await atWidth(390, async () => {
        const user = await thePhonePage();

        await user.type(titleBox(), '!');
        await user.click(await screen.findByRole('button', { name: 'Priority' }));
        await user.click(await screen.findByRole('menuitemradio', { name: 'High' }));

        expect(screen.getByText('2 changes')).toBeVisible();
      });
    });

    it('counts a Panel filed on from the page as a change', async () => {
      await atWidth(390, async () => {
        held.dashboards = [{ id: 'd1', name: 'Work' }];
        held.panels = [aPanelNamed('p-errands', 'Errands')];
        const user = await thePhonePage();

        await user.click(await screen.findByLabelText('Find a Panel to file on'));
        await user.type(await screen.findByRole('searchbox', { name: 'Find a Panel to file on' }), 'err');
        await user.click(await screen.findByRole('button', { name: /Errands/ }));

        expect(screen.getByText('1 change')).toBeVisible();
      });
    });
  });

  describe('on a phone, Save sends the changes and keeps the page open, and Cancel puts them back', () => {
    it('Save of a changed title sends it, keeps the page open and reads Close again', async () => {
      await atWidth(390, async () => {
        const user = await thePhonePage();
        applyingWhatIsSent();
        await user.type(titleBox(), ' now');

        await user.click(screen.getByRole('button', { name: 'Save' }));

        expect(await screen.findByRole('button', { name: 'Close' })).toBeVisible();
        expect(titleBox()).toHaveValue('Part 11 now');
        expect(sent()).toEqual([expect.objectContaining({ name: 'set_title' })]);
        expect(held.close).not.toHaveBeenCalled();
      });
    });

    it('Save of a changed chip and Panel sends one command each', async () => {
      await atWidth(390, async () => {
        held.dashboards = [{ id: 'd1', name: 'Work' }];
        held.panels = [aPanelNamed('p-errands', 'Errands')];
        const user = await thePhonePage();
        applyingWhatIsSent();
        await user.click(await screen.findByRole('button', { name: 'Priority' }));
        await user.click(await screen.findByRole('menuitemradio', { name: 'High' }));
        await user.click(await screen.findByLabelText('Find a Panel to file on'));
        await user.type(await screen.findByRole('searchbox', { name: 'Find a Panel to file on' }), 'err');
        await user.click(await screen.findByRole('button', { name: /Errands/ }));

        await user.click(screen.getByRole('button', { name: 'Save' }));

        await waitFor(() => expect(sent().map((change) => change.name)).toEqual(['set_priority', 'add_item_to_panel']));
        expect(await screen.findByRole('button', { name: 'Close' })).toBeVisible();
      });
    });

    it('Cancel after a changed title and description sends nothing and puts the stored ones back', async () => {
      await atWidth(390, async () => {
        const user = await thePhonePage(anItem({ description: 'Stored notes' }));
        await user.type(titleBox(), ' now');
        await user.type(descriptionBox(), ' more');

        await user.click(screen.getByRole('button', { name: 'Cancel' }));

        expect(await screen.findByRole('button', { name: 'Close' })).toBeVisible();
        expect(held.send).not.toHaveBeenCalled();
        expect(held.close).not.toHaveBeenCalled();
        expect(titleBox()).toHaveValue('Part 11');
        expect(descriptionBox()).toHaveValue('Stored notes');
      });
    });

    it('Cancel shows a title changed in another tab while this one was editing', async () => {
      await atWidth(390, async () => {
        const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
        const shell = () => (
          <QueryClientProvider client={client}>
            <ItemForm />
          </QueryClientProvider>
        );
        held.items = [anItem()];
        const { rerender } = render(shell());
        const user = userEvent.setup();
        await user.type(await screen.findByLabelText('Title'), '!');

        held.items = [anItem({ title: 'Part 12' })];
        rerender(shell());
        await user.click(screen.getByRole('button', { name: 'Cancel' }));

        await waitFor(() => expect(titleBox()).toHaveValue('Part 12'));
      });
    });

    it('Close with nothing changed closes the page and sends nothing', async () => {
      await atWidth(390, async () => {
        const user = await thePhonePage();

        await user.click(screen.getByRole('button', { name: 'Close' }));

        expect(held.close).toHaveBeenCalledTimes(1);
        expect(held.send).not.toHaveBeenCalled();
      });
    });

    it('a Save the server refuses stays on the page, with the reason and what was typed', async () => {
      await atWidth(390, async () => {
        const user = await thePhonePage();
        held.send.mockRejectedValueOnce(new Error('Refused.'));
        await user.type(titleBox(), ' now');

        await user.click(screen.getByRole('button', { name: 'Save' }));

        expect(await screen.findByRole('alert')).toHaveTextContent('Refused.');
        expect(titleBox()).toHaveValue('Part 11 now');
        expect(screen.getByRole('button', { name: 'Cancel' })).toBeVisible();
      });
    });

    it('a form being edited at a desk keeps what was typed when the window narrows to a page', async () => {
      const user = await atWidth(1024, () => theForm());
      await user.type(titleBox(), ' now');

      await atWidth(390, async () => {
        act(() => {
          window.dispatchEvent(new Event('resize'));
        });

        expect(await screen.findByRole('button', { name: 'Save' })).toBeVisible();
        expect(titleBox()).toHaveValue('Part 11 now');
      });
    });
  });

  describe('on a phone, only four chips show until More… is tapped', () => {
    it('shows Status, Category, Priority and Due date, and the rest after More…', async () => {
      await atWidth(390, async () => {
        const user = await thePhonePage();
        const fields = within(await screen.findByRole('group', { name: 'Fields' }));

        expect(fields.getAllByRole('button').map((chip) => chip.textContent)).toEqual([
          'To do',
          'Category',
          'Priority',
          'Due date',
          'More…',
        ]);

        await user.click(fields.getByRole('button', { name: 'More…' }));

        expect(fields.queryByRole('button', { name: 'More…' })).toBeNull();
        for (const chip of ['Wait for reply…', '+ Attach']) {
          expect(fields.getByRole('button', { name: chip })).toBeVisible();
        }
      });
    });
  });

  describe('on a phone, the tabs are under ⋯ and ‹ Item comes back', () => {
    it('draws no tabs, and ⋯ lists Attachments, Details, Relations and Suggestions', async () => {
      await atWidth(390, async () => {
        const user = await thePhonePage();

        expect(screen.queryByRole('tab')).toBeNull();
        await user.click(screen.getByRole('button', { name: 'More' }));

        expect(entriesOf(await screen.findByRole('menu'))).toEqual(['Attachments', 'Details', 'Relations', 'Suggestions']);
      });
    });

    it('Details opens the tab with ‹ Item in the header, and ‹ Item comes back to the page', async () => {
      await atWidth(390, async () => {
        const user = await thePhonePage();

        await user.click(screen.getByRole('button', { name: 'More' }));
        await user.click(await screen.findByRole('menuitem', { name: 'Details' }));

        expect(await screen.findByRole('tabpanel', { name: 'Details' })).toBeVisible();
        expect(screen.getByRole('button', { name: '‹ Item' })).toBeVisible();

        await user.click(screen.getByRole('button', { name: '‹ Item' }));

        expect(screen.getByRole('tabpanel', { name: 'Item' })).toBeVisible();
        expect(screen.getByRole('button', { name: 'Close' })).toBeVisible();
      });
    });

    it('a desk keeps its tabs', async () => {
      await atWidth(1024, async () => {
        await theForm();

        expect(screen.getAllByRole('tab').map((tab) => tab.textContent)).toContain('Details');
      });
    });
  });

  describe('on a phone, the bottom bar asks before the page gives up changes', () => {
    it('publishes the page and its change count, and clears it when the page is gone', async () => {
      await atWidth(390, async () => {
        const user = await thePhonePage();
        expect(openItemPage()).toMatchObject({ changes: 0 });

        await user.type(titleBox(), '!');
        expect(openItemPage()).toMatchObject({ changes: 1 });

        cleanup();
        expect(openItemPage()).toBeNull();
      });
    });

    it('asks “Discard 1 change?”, and Keep editing keeps the page with its change', async () => {
      await atWidth(390, async () => {
        const user = await thePhonePage();
        await user.type(titleBox(), '!');
        const leave = vi.fn();

        act(() => openItemPage()!.ask(leave));
        const question = await screen.findByRole('alertdialog');
        expect(within(question).getByText('Discard 1 change?')).toBeVisible();
        await user.click(within(question).getByRole('button', { name: 'Keep editing' }));

        expect(leave).not.toHaveBeenCalled();
        expect(screen.queryByRole('alertdialog')).toBeNull();
        expect(titleBox()).toHaveValue('Part 11!');
        expect(screen.getByText('1 change')).toBeVisible();
      });
    });

    it('Discard gives the changes up, sends nothing and goes on to leave', async () => {
      await atWidth(390, async () => {
        const user = await thePhonePage();
        await user.type(titleBox(), '!');
        const left = vi.fn(() => expect(openItemPage()).toMatchObject({ changes: 0 }));

        act(() => openItemPage()!.ask(left));
        await user.click(await screen.findByRole('button', { name: 'Discard changes' }));

        expect(left).toHaveBeenCalledTimes(1);
        expect(held.send).not.toHaveBeenCalled();
        expect(titleBox()).toHaveValue('Part 11');
      });
    });
  });

  /**
   * "Give an Item's attachments a tab of their own, and call What Cockpit
   * changed Suggestions" (issue 1410): on the Item tab the files are one line
   * under *On panels*, at a desk and on a phone alike. Whether the form's
   * tabs fit one row and the description spans its width is the browser's
   * (tests/e2e/item-editing.test.ts).
   */
  describe('on the Item tab an Item’s files are one line, and no line at all without files', () => {
    const places = [
      { where: 'a desk', width: null, open: () => theForm() },
      { where: 'a phone', width: 390, open: () => thePhonePage() },
    ];
    const inPlace = <T,>(width: number | null, run: () => Promise<T>) => (width === null ? run() : atWidth(width, run));
    const theLine = () => screen.queryByRole('group', { name: 'Attachments' });
    const theCount = () => screen.queryByRole('button', { name: /^\d+ attachments?$/ });
    const files = (count: number) =>
      Array.from({ length: count }, (_, at) => anAttachment({ id: `attachment-${at + 1}`, filename: `scan-${at + 1}.pdf`, contentType: 'application/pdf' }));

    it.each(places)('with no files there is no line and no box, only + Attach, on $where', async ({ width, open }) => {
      await inPlace(width, async () => {
        const user = (await open()) ?? userEvent.setup();
        // A phone's chips keep + Attach behind More….
        if (width !== null) await user.click(await screen.findByRole('button', { name: 'More…' }));

        expect(await screen.findByRole('button', { name: '+ Attach' })).toBeVisible();
        expect(theLine()).toBeNull();
        expect(theCount()).toBeNull();
        expect(screen.queryByRole('button', { name: 'Add' })).toBeNull();
      });
    });

    it.each(places)('an image and a PDF are a thumbnail and a file icon, each opening its file, then “2 attachments →”, on $where', async ({ width, open }) => {
      await inPlace(width, async () => {
        held.attachments = [anAttachment(), anAttachment({ id: 'attachment-2', filename: 'scan.pdf', contentType: 'application/pdf' })];
        await open();

        const line = within(await screen.findByRole('group', { name: 'Attachments' }));
        const thumbnail = line.getByRole('link', { name: 'receipt.png' });
        const icon = line.getByRole('link', { name: 'scan.pdf' });
        expect(thumbnail).toHaveAttribute('href', attachmentUrl('attachment-1'));
        expect(within(thumbnail).getByRole('img')).toBeVisible();
        expect(icon).toHaveAttribute('href', attachmentUrl('attachment-2'));
        for (const file of [thumbnail, icon]) expect(file).toHaveAttribute('target', '_blank');
        expect(within(icon).queryByRole('img')).toBeNull();
        expect(theCount()).toHaveTextContent('2 attachments →');
      });
    });

    it.each(
      places.flatMap((place) => [
        { ...place, situation: 'one file', count: 1, icons: 1, says: '1 attachment →' },
        { ...place, situation: 'six files', count: 6, icons: 4, says: '6 attachments →' },
      ]),
    )('$situation show $icons icons and read $says, on $where', async ({ width, open, count, icons, says }) => {
      await inPlace(width, async () => {
        held.attachments = files(count);
        await open();

        const line = within(await screen.findByRole('group', { name: 'Attachments' }));
        expect(line.getAllByRole('link')).toHaveLength(icons);
        expect(theCount()).toHaveTextContent(says);
      });
    });

    it.each(places)('a file still uploading says Attaching… and counts it, on $where', async ({ width, open }) => {
      await inPlace(width, async () => {
        const upload = heldUpload();
        const user = await open();

        await user.upload(screen.getByLabelText('Files to attach'), aPhoto());

        const line = within(await screen.findByRole('group', { name: 'Attachments' }));
        expect(line.getByText('Attaching…')).toBeVisible();
        expect(theCount()).toHaveTextContent('1 attachment →');
        await upload.land();
        expect(line.queryByText('Attaching…')).toBeNull();
      });
    });

    it.each(places)('pressing the count opens the Attachments tab, on $where', async ({ width, open }) => {
      await inPlace(width, async () => {
        held.attachments = files(2);
        const user = await open();

        await screen.findByRole('group', { name: 'Attachments' });
        await user.click(theCount()!);

        // A phone draws no tabs: the tab is named by ‹ Item, which comes back.
        if (width === null) expect(screen.getByRole('tab', { name: /^Attachments/, selected: true })).toBeVisible();
        else expect(screen.getByRole('button', { name: '‹ Item' })).toBeVisible();
        expect(screen.getByRole('tabpanel', { name: /^Attachments/ })).toBeVisible();
      });
    });
  });

  describe('on a phone, an Item’s fields are chips that say what is set', () => {
    /** A week or more off, so the chip reads the date and not a pill. */
    const FAR = '2026-09-30';
    const THE_DAY = new Date('2026-09-18T09:00:00.000Z');

    it.each([
      { situation: 'no priority', over: {}, name: 'Priority', outline: true },
      { situation: 'priority high', over: { priority: 'high' as const }, name: 'High priority', outline: false },
      { situation: 'no due date', over: {}, name: 'Due date', outline: true },
      { situation: 'a due date over a week off', over: { dueDate: FAR }, name: `Due ${dueDateLabel(FAR)}`, outline: false },
    ])('$situation', async ({ over, name, outline }) => {
      await atWidth(390, async () => {
        vi.useFakeTimers({ toFake: ['Date'] });
        vi.setSystemTime(THE_DAY);
        try {
          await thePhonePage(anItem(over));

          const chip = await screen.findByRole('button', { name });
          // Outline when nothing is set, a fill when it is.
          expect(chip.className.includes('border-shade/20')).toBe(outline);
          if ('priority' in over) expect(chip).toHaveClass('bg-priority-high');
        } finally {
          vi.useRealTimers();
        }
      });
    });

    it.each([
      { situation: 'due today', dueDate: '2026-09-18', label: 'Due today', level: 'today' as const },
      { situation: 'due in two days', dueDate: '2026-09-20', label: 'Due in 2d', level: 'near' as const },
      { situation: 'a week out', dueDate: '2026-09-25', label: 'Due in 7d', level: 'week' as const },
      { situation: 'passed', dueDate: '2026-09-15', label: 'Overdue 3d', level: 'over' as const },
    ])('a due date $situation reads as the row’s pill does, in its words and colour', async ({ dueDate, label, level }) => {
      await atWidth(390, async () => {
        vi.useFakeTimers({ toFake: ['Date'] });
        vi.setSystemTime(THE_DAY);
        try {
          await thePhonePage(anItem({ dueDate }));

          const chip = await screen.findByRole('button', { name: label });
          for (const colour of DEADLINE_PILLS[level].split(' ')) expect(chip).toHaveClass(colour);
        } finally {
          vi.useRealTimers();
        }
      });
    });

    it('is Status, Priority, Due and More…, with + Attach behind it and no chip for a type', async () => {
      await atWidth(390, async () => {
        const user = await thePhonePage(anItem({ startedAt: '2026-09-01T08:00:00.000Z' }));

        expect(await screen.findByRole('button', { name: 'In progress' })).toBeVisible();
        expect(screen.getByRole('button', { name: 'Priority' })).toBeVisible();
        expect(screen.getByRole('button', { name: 'Due date' })).toBeVisible();
        expect(screen.queryByRole('button', { name: '+ Attach' })).toBeNull();
        await user.click(screen.getByRole('button', { name: 'More…' }));
        expect(screen.getByRole('button', { name: '+ Attach' })).toBeVisible();
        expect(screen.queryByRole('button', { name: /^(Type|No type|Task|Idea)$/ })).toBeNull();
      });
    });

    it('at 768px they are today’s controls, with no chips', async () => {
      await atWidth(768, async () => {
        await theForm();

        expect(statusChip()).toBeVisible();
        expect(screen.getByRole('button', { name: 'Today' })).toBeVisible();
        expect(screen.getByRole('button', { name: 'High priority' })).toBeVisible();
        // + Attach is the line's own, a plain button beside the flags and not a chip.
        expect(screen.getByRole('button', { name: '+ Attach' }).className).not.toContain('rounded-full');
        expect(screen.queryByRole('button', { name: 'Due date' })).toBeNull();
      });
    });
  });

  describe('on a phone, a chip’s choice is saved with the rest', () => {
    const THE_DAY = new Date('2026-09-18T09:00:00.000Z');
    type User = ReturnType<typeof userEvent.setup>;

    /** The picker the chip opens, then one entry of it. */
    async function pick(user: User, chip: string | RegExp, entry: string | RegExp) {
      await user.click(await screen.findByRole('button', { name: chip }));
      await user.click(await screen.findByRole('menuitemradio', { name: entry }));
    }

    async function saved(user: User) {
      await user.click(screen.getByRole('button', { name: 'Save' }));
      await screen.findByRole('button', { name: 'Close' });
      expect(held.close).not.toHaveBeenCalled();
    }

    it.each([
      {
        situation: 'In progress',
        over: {},
        choose: (user: User) => pick(user, 'To do', 'In progress'),
        asks: { name: 'set_started', payload: { started: true } },
      },
      {
        situation: 'a priority level',
        over: {},
        choose: (user: User) => pick(user, 'Priority', 'High'),
        asks: { name: 'set_priority', payload: { priority: 'high' } },
      },
      {
        situation: 'No priority, on an item that has one',
        over: { priority: 'normal' as const },
        choose: (user: User) => pick(user, 'Normal priority', 'No priority'),
        asks: { name: 'set_priority', payload: { priority: null } },
      },
    ])('$situation is sent on Save, and not before', async ({ over, choose, asks }) => {
      await atWidth(390, async () => {
        const user = await thePhonePage(anItem(over));

        await choose(user);
        expect(held.send).not.toHaveBeenCalled();
        await saved(user);

        expect(sent().map((change) => change.name)).toEqual([asks.name]);
        expect(sent()[0]).toMatchObject({ payload: asks.payload });
      });
    });

    it('ticks the current Status', async () => {
      await atWidth(390, async () => {
        const user = await thePhonePage(anItem({ startedAt: '2026-09-01T08:00:00.000Z' }));

        await user.click(await screen.findByRole('button', { name: 'In progress' }));
        expect(await screen.findByRole('menuitemradio', { name: 'In progress' })).toHaveAttribute('aria-checked', 'true');
        expect(screen.getByRole('menuitemradio', { name: 'To do' })).toHaveAttribute('aria-checked', 'false');
      });
    });

    it.each([
      { situation: 'Today', entry: 'Today', day: dueToday },
      { situation: 'Tomorrow', entry: 'Tomorrow', day: dueTomorrow },
      { situation: '+7d', entry: '+7d', day: dueSevenDaysOut },
    ])('Due, $situation, sends that date counted from the clock', async ({ entry, day }) => {
      await atWidth(390, async () => {
        vi.useFakeTimers({ toFake: ['Date'] });
        vi.setSystemTime(THE_DAY);
        try {
          const user = await thePhonePage();

          await user.click(await screen.findByRole('button', { name: 'Due date' }));
          await user.click(await screen.findByRole('button', { name: entry }));
          await saved(user);

          expect(sent().map((change) => change.name)).toEqual(['set_due_date']);
          expect(sent()[0]).toMatchObject({ payload: { dueDate: day(THE_DAY) } });
        } finally {
          vi.useRealTimers();
        }
      });
    });

    it('Due, a picked date, sends that date', async () => {
      await atWidth(390, async () => {
        const user = await thePhonePage();

        await user.click(await screen.findByRole('button', { name: 'Due date' }));
        fireEvent.change(await screen.findByLabelText('Pick a date'), { target: { value: '2099-09-30' } });
        await saved(user);

        expect(sent()[0]).toMatchObject({ name: 'set_due_date', payload: { dueDate: '2099-09-30' } });
      });
    });

    it('Due, a picked date, leaves the picker open for the rest of a typed one', async () => {
      await atWidth(390, async () => {
        const user = await thePhonePage();

        await user.click(await screen.findByRole('button', { name: 'Due date' }));
        fireEvent.change(await screen.findByLabelText('Pick a date'), { target: { value: '0002-09-18' } });

        expect(screen.getByLabelText('Pick a date')).toBeVisible();
        fireEvent.change(screen.getByLabelText('Pick a date'), { target: { value: '2099-09-18' } });
        await saved(user);
        expect(sent()[0]).toMatchObject({ payload: { dueDate: '2099-09-18' } });
      });
    });

    it('Due, Clear, clears the date', async () => {
      await atWidth(390, async () => {
        const user = await thePhonePage(anItem({ dueDate: '2099-09-30' }));

        await user.click(await screen.findByRole('button', { name: /^Due / }));
        await user.click(await screen.findByRole('button', { name: 'Clear' }));
        await saved(user);

        expect(sent().map((change) => change.name)).toEqual(['set_due_date']);
        expect(sent()[0]).toMatchObject({ payload: { dueDate: null } });
      });
    });

    it('a chip changed, then Cancel, sends nothing and puts the chip back', async () => {
      await atWidth(390, async () => {
        const user = await thePhonePage();

        await pick(user, 'Priority', 'High');
        await user.click(screen.getByRole('button', { name: 'Cancel' }));

        expect(held.send).not.toHaveBeenCalled();
        expect(await screen.findByRole('button', { name: 'Close' })).toBeVisible();
        expect(screen.getByRole('button', { name: 'Priority' })).toBeVisible();
        expect(held.close).not.toHaveBeenCalled();
      });
    });
  });

  describe('on a phone, + Attach opens the file picker', () => {
    it('a file chosen joins the files line', async () => {
      await atWidth(390, async () => {
        const user = await thePhonePage();
        const upload = heldUpload();
        const picker = screen.getByLabelText('Files to attach');
        const opened = vi.fn();
        picker.addEventListener('click', opened);

        await user.click(await screen.findByRole('button', { name: 'More…' }));
        await user.click(await screen.findByRole('button', { name: '+ Attach' }));
        expect(opened).toHaveBeenCalledTimes(1);
        await user.upload(picker, aPhoto());

        expect(screen.getByRole('button', { name: '1 attachment' })).toBeVisible();
        await upload.land();
      });
    });

    it('+ Photo beside it opens the photo picker, and a photo chosen joins the files line', async () => {
      await atWidth(390, async () => {
        const user = await thePhonePage();
        const upload = heldUpload();
        const picker = screen.getByLabelText('Photos to attach');
        const opened = vi.fn();
        picker.addEventListener('click', opened);

        const chips = within(await screen.findByRole('group', { name: 'Fields' }));
        await user.click(chips.getByRole('button', { name: 'More…' }));
        const names = chips.getAllByRole('button').map((button) => button.textContent);
        expect(names.indexOf('+ Photo')).toBe(names.indexOf('+ Attach') + 1);
        await user.click(chips.getByRole('button', { name: '+ Photo' }));
        expect(opened).toHaveBeenCalledTimes(1);
        await user.upload(picker, aPhoto());

        expect(screen.getByRole('button', { name: '1 attachment' })).toBeVisible();
        await upload.land();
      });
    });
  });

  describe('a text too long to store is refused before it is sent', () => {
    it.each([
      { situation: 'a title over the cap', box: 'Title', typed: 'x'.repeat(201) },
      { situation: 'a description over the cap', box: 'Description', typed: 'x'.repeat(60_001) },
    ])('$situation', async ({ box, typed }) => {
      const user = await theForm();
      const field = screen.getByLabelText(box);
      await user.clear(field);
      // `paste` rather than `type`: sixty thousand keystrokes is not a test.
      await user.click(field);
      await user.paste(typed);

      expect(screen.getByRole('button', { name: 'Save' })).toBeDisabled();
      expect(screen.getByRole('alert')).toBeInTheDocument();
      expect(held.send).not.toHaveBeenCalled();
    });

    // The read model lets a title from before the cap existed through on
    // purpose, so such an item opens this form with an over-cap title in the
    // box. Measured over the whole draft, that disabled Save outright and
    // refused an edit to the description for a title nothing was going to send.
    it('lets a description be written on an item whose stored title is over the cap', async () => {
      const user = await theForm(anItem({ title: 'x'.repeat(500) }));

      expect(screen.getByRole('button', { name: 'Save' })).toBeEnabled();
      await user.type(descriptionBox(), 'Tolerances');
      await user.click(screen.getByRole('button', { name: 'Save' }));

      await waitFor(() => expect(held.close).toHaveBeenCalledTimes(1));
      expect(sent().map((change) => change.name)).toEqual(['set_description']);
    });
  });

  /**
   * "Offer the other readings when a captured note says two things" (issue
   * 297): choosing a reading only fills the two boxes, exactly as typing it in
   * by hand would - it is Save that sends anything.
   */
  describe('the other readings offer to fill the two boxes, and nothing else', () => {
    // Each reading's own description differs from the item's stored one and
    // from the other reading's - so a test that reads back the empty string
    // both before and after a pick cannot pass by accident, the way one that
    // reused '' for everything did.
    const READINGS = [
      { title: 'Call Jan', description: 'Ring Jan about the invoice.', meaning: "'jan' is a person's name" },
      {
        title: 'Call in January',
        description: 'Ring in January about the invoice.',
        meaning: "'jan' is short for January",
      },
    ];

    it('shows nothing where the note had only the one reading', async () => {
      await theForm(anItem({ readings: null }));

      expect(screen.queryByText('Reads more than one way')).toBeNull();
    });

    it('offers each reading, and filling the boxes from one sends nothing on its own', async () => {
      const user = await theForm(
        anItem({ title: 'Call Jan', description: 'Mine already', readings: READINGS }),
      );

      await user.click(screen.getByRole('button', { name: /Call in January/ }));

      expect(titleBox()).toHaveValue('Call in January');
      // The box itself, not only the draft it is bound to - the editor is
      // uncontrolled and ignores a prop change once it has mounted
      // (`DescriptionBox.tsx`, "Milkdown owns its document"), so replacing
      // what it shows needs the form to remount it rather than merely
      // re-render it with a new value.
      expect(descriptionBox()).toHaveValue('Ring in January about the invoice.');
      expect(held.send).not.toHaveBeenCalled();
    });

    it('sends what a chosen reading filled the boxes with, once Save is pressed', async () => {
      const user = await theForm(
        anItem({ title: 'Call Jan', description: 'Mine already', readings: READINGS }),
      );

      await user.click(screen.getByRole('button', { name: /Call in January/ }));
      await user.click(screen.getByRole('button', { name: 'Save' }));

      await waitFor(() => expect(held.close).toHaveBeenCalledTimes(1));
      expect(sent()).toContainEqual(
        expect.objectContaining({ name: 'set_title', payload: expect.objectContaining({ title: 'Call in January' }) }),
      );
      expect(sent()).toContainEqual(
        expect.objectContaining({
          name: 'set_description',
          payload: expect.objectContaining({ description: 'Ring in January about the invoice.' }),
        }),
      );
    });

    /**
     * "Item Next action: a captured note's next step stays buried in its text"
     * (issue 1791): a reading carries a title and a description and no Next
     * action, so choosing one leaves the Next action as it was proposed.
     */
    it('leaves a proposed Next action as it is when another reading is chosen', async () => {
      const user = await theForm(
        anItem({ title: 'Call Jan', description: 'Mine already', nextAction: 'Confirm 4 Feb to Jan', readings: READINGS }),
      );

      await user.click(screen.getByRole('button', { name: /Call in January/ }));
      expect(titleBox()).toHaveValue('Call in January');
      expect(nextActionBox()).toHaveValue('Confirm 4 Feb to Jan');

      await user.click(screen.getByRole('button', { name: 'Save' }));

      await waitFor(() => expect(held.close).toHaveBeenCalledTimes(1));
      expect(sent().map((change) => change.name)).toEqual(['set_title', 'set_description']);
    });

    it('on a phone, a reading chosen fills the boxes, still to be saved, and counts as two changes', async () => {
      await atWidth(390, async () => {
        const user = await thePhonePage(
          anItem({ title: 'Call Jan', description: 'Mine already', readings: READINGS }),
        );

        await user.click(await screen.findByRole('button', { name: /Call in January/ }));

        expect(await screen.findByLabelText('Title')).toHaveValue('Call in January');
        await theEditorHasArrived();
        expect(descriptionBox()).toHaveValue('Ring in January about the invoice.');
        expect(held.send).not.toHaveBeenCalled();
        expect(screen.getByText('2 changes')).toBeVisible();

        await user.click(screen.getByRole('button', { name: 'Save' }));

        await screen.findByRole('button', { name: 'Close' });
        expect(sent()).toContainEqual(
          expect.objectContaining({ name: 'set_title', payload: expect.objectContaining({ title: 'Call in January' }) }),
        );
      });
    });

    it('says nothing about the other readings once the texts are already yours', async () => {
      await theForm(anItem({ readings: READINGS, textsSettledAt: '2026-08-12T10:00:00.000Z' }));

      expect(screen.queryByText('Reads more than one way')).toBeNull();
    });
  });

  /**
   * "Parent story: Claude rewrites a parent's description from its children…"
   * (issue 2084): a Review an older release left waiting in the stored row is
   * no longer drawn, and the description stays as it is.
   */
  describe('a new version Claude wrote of a description you edited is no longer offered', () => {
    it('draws no Review for an Item whose stored row holds one, and keeps the description', async () => {
      const waiting = { storyProposal: 'Claude’s new version of chapter 3.', storyProposedAt: '2026-11-19T10:00:00.000Z' };
      await theForm(anItem({ description: 'My own words', textsSettledAt: '2026-11-18T10:00:00.000Z', ...waiting } as Partial<Item>));

      expect(screen.queryByText(/Claude has a new version/)).toBeNull();
      expect(screen.queryByRole('button', { name: 'Review' })).toBeNull();
      expect(descriptionBox()).toHaveValue('My own words');
    });
  });

  /**
   * "Flag a captured note that says what another one already said" (issue 407):
   * the row says only that there may be one, and the form is where the other
   * note is named and can be opened. Which notes are paired at all is the
   * server's answer (apps/api/tests/integration/http/duplicate-notes.test.ts)
   * and whether a pair is drawn is tests/unit/duplicates.test.ts; what is asked
   * here is that the form draws what it is given and opens what it draws.
   */
  describe('the form says which note this one may be repeating, and opens it', () => {
    const ANOTHER_NOTE = anItem({ id: 'item-2', title: 'Part 11 audit trail, for Novy' });
    const A_THIRD_NOTE = anItem({ id: 'item-3', title: 'Novy and the audit trail' });

    it('asks which to keep for each note it is flagged against', async () => {
      held.duplicates = [
        { itemId: 'item-1', otherItemId: ANOTHER_NOTE.id },
        { itemId: A_THIRD_NOTE.id, otherItemId: 'item-1' },
      ];
      await theForm(anItem(), [ANOTHER_NOTE, A_THIRD_NOTE]);

      expect(screen.getByText('Possible duplicate · keep which one?')).toBeVisible();
      // Both of them, including the pair written the other way round - one pair
      // is one pair whichever of the two you are looking at.
      const others = await screen.findAllByRole('group', { name: 'The other note' });
      expect(others.map((card) => card.textContent)).toEqual([
        expect.stringContaining('Part 11 audit trail, for Novy'),
        expect.stringContaining('Novy and the audit trail'),
      ]);
      expect(screen.getAllByRole('group', { name: 'This note (open)' })).toHaveLength(2);
    });

    it('says nothing where this note repeats none', async () => {
      await theForm(anItem(), [ANOTHER_NOTE]);

      expect(screen.queryByText('Possible duplicate · keep which one?')).toBeNull();
    });

    /**
     * Every other test in this describe block leaves both halves in the
     * Inbox, which is the one case that predates issue 410 and tells
     * nothing about the asymmetric rule it added - a filed item's own form
     * showing what it repeats is a capability this test file has otherwise
     * never exercised.
     */
    it('shows a note this one repeats even once both are filed', async () => {
      held.filings = [
        { panelId: 'pn-1', itemId: 'item-1', position: 0 },
        { panelId: 'pn-1', itemId: ANOTHER_NOTE.id, position: 1 },
      ];
      held.duplicates = [{ itemId: 'item-1', otherItemId: ANOTHER_NOTE.id }];
      await theForm(anItem(), [ANOTHER_NOTE]);

      expect(screen.getByText('Possible duplicate · keep which one?')).toBeVisible();
      expect(screen.getByRole('group', { name: 'The other note' })).toHaveTextContent('Part 11 audit trail, for Novy');
    });
  });

  /**
   * "Choose which of two possible duplicates to keep, from the warning" (issue
   * 1451): two notes with one title are told apart by where each came from,
   * when, and the first line of what it says.
   */
  describe('the cards tell two notes apart', () => {
    const SAME_TITLE = 'Ask Novy about part 11';
    const thisNote = (over: Partial<Item> = {}) => anItem({ title: SAME_TITLE, ...over });
    const theOther = (over: Partial<Item> = {}) => anItem({ id: 'item-2', title: SAME_TITLE, ...over });

    beforeEach(() => {
      deviceIsIn('Europe/Brussels');
      deviceSpeaks('nl-BE');
      held.duplicates = [{ itemId: 'item-1', otherItemId: 'item-2' }];
    });
    afterEach(() => {
      vi.restoreAllMocks();
    });

    it('shows each one’s title, where it came from, when it was captured and the first line of its description', async () => {
      await theForm(
        thisNote({
          source: 'gmail',
          sender: 'Anna',
          createdAt: '2026-10-01T09:00:00.000Z',
          description: 'Ring Novy on Monday\nThen send the audit trail.',
        }),
        [theOther({ createdAt: '2026-10-02T07:30:00.000Z', description: 'Part 11 is about audit trails.' })],
      );

      const open = screen.getByRole('group', { name: 'This note (open)' });
      expect(open).toHaveTextContent(SAME_TITLE);
      expect(open).toHaveTextContent('Gmail · 01 Oct 2026, 11:00');
      expect(open).toHaveTextContent('Ring Novy on Monday');
      expect(open).not.toHaveTextContent('Then send the audit trail.');
      const other = screen.getByRole('group', { name: 'The other note' });
      expect(other).toHaveTextContent(SAME_TITLE);
      expect(other).toHaveTextContent('Own · 02 Oct 2026, 09:30');
      expect(other).toHaveTextContent('Part 11 is about audit trails.');
    });

    it.each([
      { situation: 'has no description', description: null, shown: 'No description' },
      { situation: 'opens with a heading', description: '# Call Novy\nThen the rest', shown: 'Call Novy' },
      { situation: 'opens with an image', description: '![](https://example.com/photo.png)\n\nCall Novy', shown: 'Call Novy' },
      { situation: 'opens with emphasis', description: '**Call** _Novy_ today', shown: 'Call Novy today' },
      { situation: 'opens with a rule', description: '---\nCall Novy', shown: 'Call Novy' },
      { situation: 'opens with a code fence', description: '```\nCall Novy\n```', shown: 'Call Novy' },
      { situation: 'opens with a quote', description: '> Call Novy', shown: 'Call Novy' },
    ])('says the first line of a description that $situation without the Markdown around it', async ({ description, shown }) => {
      await theForm(thisNote(), [theOther({ description })]);

      const text = screen.getByRole('group', { name: 'The other note' }).textContent;
      expect(text).toContain(shown);
      expect(text).not.toMatch(/[#*_\[\]`>]|---/);
    });
  });

  /**
   * "Choose which of two possible duplicates to keep, from the warning" (issue
   * 1451). Only **Open** goes to the other note without deciding; what each
   * choice draws at once is tests/unit/components/ChangesAtOnce.test.tsx, and
   * the route and the back button are tests/e2e/duplicates.test.ts.
   */
  describe('only Open goes to the other note without deciding anything', () => {
    const ANOTHER_NOTE = anItem({ id: 'item-2', title: 'Part 11 audit trail, for Novy' });

    it('does nothing when the other note’s title is pressed', async () => {
      held.duplicates = [{ itemId: 'item-1', otherItemId: ANOTHER_NOTE.id }];
      const user = await theForm(anItem(), [ANOTHER_NOTE]);

      await user.click(within(screen.getByRole('group', { name: 'The other note' })).getByText('Part 11 audit trail, for Novy'));

      expect(held.open).not.toHaveBeenCalled();
      expect(sent()).toEqual([]);
    });

    it('opens the other note’s form, and neither dismisses nor settles anything', async () => {
      held.duplicates = [{ itemId: 'item-1', otherItemId: ANOTHER_NOTE.id }];
      const user = await theForm(anItem(), [ANOTHER_NOTE]);

      await user.click(within(screen.getByRole('group', { name: 'The other note' })).getByRole('button', { name: 'Open' }));

      expect(held.open).toHaveBeenCalledWith(ANOTHER_NOTE.id);
      expect(sent()).toEqual([]);
    });

    it('offers Open on the other note’s card only', async () => {
      held.duplicates = [{ itemId: 'item-1', otherItemId: ANOTHER_NOTE.id }];
      await theForm(anItem(), [ANOTHER_NOTE]);

      expect(within(screen.getByRole('group', { name: 'This note (open)' })).queryByRole('button', { name: 'Open' })).toBeNull();
    });
  });

  /**
   * "Choose which of two possible duplicates to keep, from the warning" (issue
   * 1451): each **Keep this one** keeps the note on its card and dismisses the
   * other, with the usual way back. The bar itself is `UndoWhatJustHappened`'s
   * own (`tests/unit/undo.test.tsx`), found by text and clicked by `fireEvent`
   * for the reason the settling describe below gives.
   */
  describe('keeping one of two possible duplicates dismisses the other', () => {
    const ANOTHER_NOTE = anItem({ id: 'item-2', title: 'Part 11 audit trail, for Novy' });
    const A_THIRD_NOTE = anItem({ id: 'item-3', title: 'Novy and the audit trail' });
    const keepOn = (heading: string, block = 0) =>
      within(screen.getAllByRole('group', { name: heading })[block]!).getByRole('button', { name: 'Keep this one' });
    const dismissals = () =>
      held.send.mock.calls
        .map((call) => (call as unknown as [{ name: string; payload: { itemId: string; dismissed: boolean } }])[0])
        .filter((change) => change.name === 'set_dismissed')
        .map((change) => [change.payload.itemId, change.payload.dismissed]);

    beforeEach(() => {
      held.duplicates = [{ itemId: 'item-1', otherItemId: ANOTHER_NOTE.id }];
    });

    it('dismisses this note and opens the other one, from the other note’s card', async () => {
      const user = await theForm(anItem(), [ANOTHER_NOTE], true);

      await user.click(keepOn('The other note'));

      expect(dismissals()).toEqual([['item-1', true]]);
      expect(held.show).toHaveBeenCalledWith(ANOTHER_NOTE.id);
      expect(await screen.findByText('“Part 11” dismissed')).toBeVisible();
    });

    it('dismisses the other note and leaves the form on this one, from this note’s card', async () => {
      const user = await theForm(anItem(), [ANOTHER_NOTE], true);

      await user.click(keepOn('This note (open)'));

      expect(dismissals()).toEqual([['item-2', true]]);
      expect(held.open).not.toHaveBeenCalled();
      expect(held.close).not.toHaveBeenCalled();
      expect(await screen.findByText('“Part 11 audit trail, for Novy” dismissed')).toBeVisible();
    });

    it('brings the other note back when keeping this one is undone', async () => {
      const user = await theForm(anItem(), [ANOTHER_NOTE], true);
      await user.click(keepOn('This note (open)'));

      held.send.mockClear();
      fireEvent.click(await screen.findByText('Undo'));

      expect(dismissals()).toEqual([['item-2', false]]);
    });

    it('dismisses only the note of the block it was pressed in, when flagged against two', async () => {
      held.duplicates = [
        { itemId: 'item-1', otherItemId: ANOTHER_NOTE.id },
        { itemId: 'item-1', otherItemId: A_THIRD_NOTE.id },
      ];
      const user = await theForm(anItem(), [ANOTHER_NOTE, A_THIRD_NOTE]);
      expect(screen.getAllByRole('group', { name: 'The other note' })[1]).toHaveTextContent(A_THIRD_NOTE.title);

      await user.click(keepOn('This note (open)', 1));

      expect(dismissals()).toEqual([[A_THIRD_NOTE.id, true]]);
    });

    it('says in the bar that the other note was not dismissed, and why, where keeping this one is refused', async () => {
      held.send.mockRejectedValueOnce(new Error('That note is locked.'));
      const user = await theForm(anItem(), [ANOTHER_NOTE], true);

      await user.click(keepOn('This note (open)'));

      expect(await screen.findByText('“Part 11 audit trail, for Novy” was not dismissed. That note is locked.')).toBeVisible();
    });

    it('says in the bar that this note was not dismissed, and why, where keeping the other one is refused after its form has opened', async () => {
      held.send.mockRejectedValueOnce(new Error('That note is locked.'));
      const user = await theForm(anItem(), [ANOTHER_NOTE], true);

      await user.click(keepOn('The other note'));

      expect(held.show).toHaveBeenCalledWith(ANOTHER_NOTE.id);
      expect(await screen.findByText('“Part 11” was not dismissed. That note is locked.')).toBeVisible();
    });
  });

  /**
   * "Say a flagged pair is not a duplicate" (issue 408): the pair gets its own
   * way to be settled, distinct from keeping either note - and settling offers
   * the way back the same bar every other change does.
   */
  describe('settling a pair as not a duplicate', () => {
    const ANOTHER_NOTE = anItem({ id: 'item-2', title: 'Part 11 audit trail, for Novy' });

    it('settles the pair this block names, not the one this form is', async () => {
      held.duplicates = [{ itemId: 'item-1', otherItemId: ANOTHER_NOTE.id }];
      const user = await theForm(anItem(), [ANOTHER_NOTE]);

      await user.click(screen.getByRole('button', { name: 'Keep both: not a duplicate' }));

      expect(sent()).toContainEqual(
        expect.objectContaining({
          name: 'set_duplicate_settled',
          payload: expect.objectContaining({
            itemId: 'item-1',
            otherItemId: ANOTHER_NOTE.id,
            settled: true,
          }),
        }),
      );
      // Neither note is opened or dismissed - settling the pair keeps both.
      expect(held.open).not.toHaveBeenCalled();
      expect(sent().map((change) => change.name)).toEqual(['set_duplicate_settled']);
    });

    it('says so, and offers no undo, where settling is refused', async () => {
      held.duplicates = [{ itemId: 'item-1', otherItemId: ANOTHER_NOTE.id }];
      held.send.mockRejectedValueOnce(new Error('That did not reach the server. Try again.'));
      const user = await theForm(anItem(), [ANOTHER_NOTE]);

      await user.click(screen.getByRole('button', { name: 'Keep both: not a duplicate' }));

      expect(await screen.findByRole('alert')).toHaveTextContent('That did not reach the server');
      expect(screen.queryByRole('status')).toBeNull();
    });

    /**
     * The bar itself is `UndoWhatJustHappened`'s own (`tests/unit/undo.test.tsx`);
     * what is asked here is that settling from the form offers *this* change's
     * inverse.
     *
     * **Found by text and clicked by `fireEvent`, not by role and `user.click`.**
     * The form is a Radix `Dialog`, which marks every sibling outside itself
     * `aria-hidden` while it is open - this bar included, since it is mounted
     * above the router rather than inside the dialog. A real browser still
     * lets a mouse reach it (`pointer-events-auto`, undo.tsx, proved by hand
     * in the browser pass this issue's own definition of done requires), but
     * `user.click` deliberately refuses to interact with anything under an
     * `aria-hidden` ancestor - correctly, since a screen reader could not
     * reach it either, which is the one part of this still open as a
     * follow-up. `fireEvent` proves the wiring - that settling from the form
     * offers this change's own inverse - without asserting reachability this
     * tier cannot honestly claim either way.
     */
    it('offers the way back, which settles it false again', async () => {
      held.duplicates = [{ itemId: 'item-1', otherItemId: ANOTHER_NOTE.id }];
      const user = await theForm(anItem(), [ANOTHER_NOTE], true);

      await user.click(screen.getByRole('button', { name: 'Keep both: not a duplicate' }));

      const undo = await screen.findByText('Undo');
      held.send.mockClear();
      fireEvent.click(undo);

      expect(sent()).toContainEqual(
        expect.objectContaining({
          name: 'set_duplicate_settled',
          payload: expect.objectContaining({
            itemId: 'item-1',
            otherItemId: ANOTHER_NOTE.id,
            settled: false,
          }),
        }),
      );
    });
  });

  describe('New section on the form goes where the Item’s first Panel says, dated today', () => {
    beforeEach(() => {
      vi.useFakeTimers({ toFake: ['Date'] });
      vi.setSystemTime(new Date('2026-11-23T12:00:00Z'));
    });
    afterEach(() => {
      vi.useRealTimers();
    });

    it.each([
      { place: 'top', newSectionsAt: 'top' as const },
      { place: 'bottom', newSectionsAt: null },
    ])('at the $place', async ({ place, newSectionsAt }) => {
      held.panels = [{ ...aPanelNamed('p-jobs', 'Interviews'), newSectionsAt } as Panel];
      held.filings = [{ panelId: 'p-jobs', itemId: 'item-1', position: 0 }];
      await theForm(anItem());

      expect(screen.getByTestId('new-section')).toHaveTextContent(`${momentDateLabel('2026-11-23T12:00:00Z')} at the ${place}`);
    });
  });

  /**
   * "Attach a file to an item" (issue 441). What actually lands in R2 and
   * comes back on a real download is proved through the real interface in
   * apps/api/tests/integration/http/attachments.test.ts; what is asked here
   * is what the form draws from the snapshot it is handed, and what
   * removing sends.
   */
  describe('the Attachments tab lists every file as its chip with ✕, then + Add, and carries the count', () => {
    const theTab = () => screen.getByRole('tab', { name: /^Attachments/ });
    /** The tab opened, and its panel to look inside: the Item tab's own line is drawn beside it here, since only the browser hides what is not showing. */
    const openedTab = async (user: Awaited<ReturnType<typeof theForm>>) => {
      await user.click(theTab());
      return within(screen.getByRole('tabpanel', { name: /^Attachments/ }));
    };

    it('shows only this item’s own, each opening its own address', async () => {
      held.attachments = [
        anAttachment(),
        anAttachment({ id: 'attachment-2', itemId: 'item-2', filename: 'other.pdf' }),
      ];
      const user = await theForm(anItem({ id: 'item-1' }), [anItem({ id: 'item-2' })]);

      const list = await openedTab(user);

      expect(list.getByText('receipt.png')).toBeVisible();
      expect(list.getByText('2.0 KB')).toBeVisible();
      expect(list.queryByText('other.pdf')).toBeNull();
      const chip = list.getByRole('link', { name: /receipt\.png/ });
      expect(chip).toHaveAttribute('href', attachmentUrl('attachment-1'));
      // In a tab of its own, never over Cockpit.
      expect(chip).toHaveAttribute('target', '_blank');
    });

    it('with no files has no chips, only + Add and “or drop, or paste”, and the tab reads Attachments with no count', async () => {
      const user = await theForm(anItem());

      const list = await openedTab(user);

      expect(list.queryByRole('link')).toBeNull();
      expect(list.getByRole('button', { name: '+ Add' })).toBeVisible();
      expect(list.getByText('or drop, or paste')).toBeVisible();
      expect(theTab()).toHaveAccessibleName('Attachments');
    });

    it.each([
      { situation: 'two files', held: 2, name: 'Attachments 2' },
      { situation: 'three files', held: 3, name: 'Attachments 3' },
    ])('the tab reads “$name” with $situation', async ({ held: count, name }) => {
      held.attachments = Array.from({ length: count }, (_, at) => anAttachment({ id: `attachment-${at + 1}`, filename: `scan-${at + 1}.pdf` }));
      await theForm(anItem({ id: 'item-1' }));

      expect(theTab()).toHaveAccessibleName(name);
    });

    it('lists three files, each with its name and size', async () => {
      held.attachments = [1, 2, 3].map((at) => anAttachment({ id: `attachment-${at}`, filename: `scan-${at}.pdf`, size: at * 1024 }));
      const user = await theForm(anItem({ id: 'item-1' }));

      const list = await openedTab(user);

      for (const at of [1, 2, 3]) {
        expect(list.getByText(`scan-${at}.pdf`)).toBeVisible();
        expect(list.getByText(`${at}.0 KB`)).toBeVisible();
      }
      expect(list.getAllByRole('button', { name: /^Remove / })).toHaveLength(3);
    });

    it('a file chosen with + Add reads Attaching…, then is its chip', async () => {
      const upload = heldUpload();
      const user = await theForm(anItem({ id: 'item-1' }));
      const list = await openedTab(user);

      await user.upload(screen.getByLabelText('Files to attach'), aPhoto());

      expect(list.getByText('Attaching…')).toBeVisible();
      await upload.land();
      expect(list.queryByText('Attaching…')).toBeNull();
      expect(list.getByRole('link', { name: /photo\.png/ })).toHaveAttribute('href', attachmentUrl(upload.attachmentId()));
    });

    // + Photo is drawn for the narrow layout only by a class (`sm:hidden`), which no jsdom test can resolve; the phone and desk widths are the browser walk's.
    it('offers + Photo beside + Add, asking for images only where + Add asks for any file', async () => {
      const user = await theForm(anItem({ id: 'item-1' }));
      const list = await openedTab(user);

      expect(list.getByRole('button', { name: '+ Photo' })).toBeInTheDocument();
      expect(list.getByRole('button', { name: '+ Add' })).toBeInTheDocument();
      expect(screen.getByLabelText('Photos to attach')).toHaveAttribute('accept', 'image/*');
      expect(screen.getByLabelText('Photos to attach')).toHaveAttribute('multiple');
      expect(screen.getByLabelText('Files to attach')).not.toHaveAttribute('accept');
    });

    it('a photo chosen with + Photo reads Attaching…, then is its chip, as a file from + Add is', async () => {
      const upload = heldUpload();
      const user = await theForm(anItem({ id: 'item-1' }));
      const list = await openedTab(user);

      await user.upload(screen.getByLabelText('Photos to attach'), aPhoto());

      expect(list.getByText('Attaching…')).toBeVisible();
      await upload.land();
      expect(list.getByRole('link', { name: /photo\.png/ })).toHaveAttribute('href', attachmentUrl(upload.attachmentId()));
    });

    it('the remove control sends a remove for this attachment, this item', async () => {
      held.attachments = [anAttachment()];
      const user = await theForm(anItem({ id: 'item-1' }));
      const list = await openedTab(user);

      await user.click(list.getByRole('button', { name: 'Remove receipt.png' }));

      expect(sent()).toContainEqual(
        expect.objectContaining({
          name: 'remove_attachment',
          payload: expect.objectContaining({ itemId: 'item-1', attachmentId: 'attachment-1' }),
        }),
      );
    });

    it('uploads a Markdown file the device reports no type for, as Markdown', async () => {
      const user = await theForm(anItem({ id: 'item-1' }));
      const notes = new File(['# Notes'], 'notes.md', { type: '' });

      await user.upload(screen.getByLabelText('Files to attach'), notes);

      await waitFor(() => expect(uploadAttachment).toHaveBeenCalledTimes(1));
      const sent = vi.mocked(uploadAttachment).mock.calls[0]![0].file;
      expect([sent.name, sent.type, await sent.text()]).toEqual(['notes.md', 'text/markdown', '# Notes']);
      expect(screen.queryByRole('alert')).toBeNull();
    });

    /**
     * A bug caught in review: an earlier version cleared the refusal the
     * moment the *next* file in the same drop succeeded, which a case
     * rejecting only one file at a time could never catch.
     */
    it('keeps the refusal visible when another file in the same drop succeeds', async () => {
      const user = await theForm(anItem({ id: 'item-1' }));
      const input = screen.getByLabelText('Files to attach');
      const rejected = new File(['just words'], 'notes.zip', { type: 'application/zip' });
      const accepted = new File(['bytes'], 'receipt.png', { type: 'image/png' });

      await user.upload(input, [rejected, accepted]);

      await waitFor(() =>
        expect(uploadAttachment).toHaveBeenCalledWith(expect.objectContaining({ file: accepted })),
      );
      expect(screen.getByRole('alert')).toHaveTextContent(
        '"notes.zip" is not a kind of file Cockpit accepts.',
      );
      expect(uploadAttachment).toHaveBeenCalledTimes(1);
    });
  });

  /**
   * "Embed an image inline in an item's description", issue 442: the form's
   * half - where an image is attached, what is said when it is not, and a
   * file dropped or pasted anywhere else on the form. Where it lands in the
   * text is the editor's, in tests/unit/description/RichDescription.test.tsx.
   */
  describe('an image in the description is an attachment of the item', () => {
    it('is attached to this item, in the text at its address before the upload answers, and a chip once it has', async () => {
      const upload = heldUpload();
      const user = await theForm(anItem({ id: 'item-1' }));

      await user.upload(imageInput(), aPhoto());

      expect(uploadAttachment).toHaveBeenCalledWith(
        expect.objectContaining({ itemId: 'item-1', workspaceId: 'ws-work', file: aPhotoFile }),
      );
      expect(descriptionBox()).toHaveValue(`![photo.png](${attachmentUrl(upload.attachmentId())})`);
      expect(screen.getByText('Attaching…')).toBeVisible();
      await upload.land();
      expect(descriptionBox()).toHaveValue(`![photo.png](${attachmentUrl(upload.attachmentId())})`);
      expect(screen.queryByText('Attaching…')).toBeNull();
      expect(screen.getByRole('link', { name: /photo\.png/ })).toHaveAttribute(
        'href',
        attachmentUrl(upload.attachmentId()),
      );
    });

    it.each([
      {
        situation: 'the server refuses it',
        failure: new CommandRefused(413, 'That file is too large to attach.'),
        said: 'photo.png was not put in the description. That file is too large to attach.',
      },
      {
        situation: 'the connection drops',
        failure: new TypeError('Failed to fetch'),
        said: 'photo.png was not put in the description. That did not reach the server. Try again.',
      },
    ])('says why in the undo bar when $situation, and takes the image back out of the text', async ({ failure, said }) => {
      const upload = heldUpload();
      const user = await theForm(anItem(), [], true);
      await user.upload(imageInput(), aPhoto());
      expect(descriptionBox()).not.toHaveValue('');

      await upload.fail(failure);

      expect(await screen.findByText(said)).toBeVisible();
      expect(descriptionBox()).toHaveValue('');
      expect(screen.queryByText('Attaching…')).toBeNull();
      expect(screen.queryByRole('link', { name: /photo\.png/ })).toBeNull();
    });
  });

  describe('a file dropped or pasted on the form outside the description text is attached', () => {
    it.each([
      { situation: 'the title', target: () => titleBox() },
      { situation: 'empty space on the form', target: () => screen.getByRole('dialog') },
    ])('attaches one dropped on $situation, highlighting the form while it is dragged over', async ({ target }) => {
      await theForm(anItem({ id: 'item-1' }));
      const carrying = { dataTransfer: { types: ['Files'], files: [aPhoto()] } };

      fireEvent.dragOver(target(), carrying);
      expect(screen.getByRole('dialog')).toHaveClass('ring-accent');
      fireEvent.drop(target(), carrying);

      expect(screen.getByRole('dialog')).not.toHaveClass('ring-accent');
      await waitFor(() =>
        expect(uploadAttachment).toHaveBeenCalledWith(expect.objectContaining({ itemId: 'item-1', file: aPhotoFile })),
      );
    });

    it.each([
      { situation: 'the title', target: () => titleBox(), attached: 1 },
      { situation: 'empty space on the form', target: () => screen.getByRole('dialog'), attached: 1 },
      { situation: 'the description text', target: () => descriptionBox(), attached: 0 },
      {
        situation: 'the dimmed page just outside the form',
        target: () => document.querySelector('.bg-scrim\\/30')!,
        attached: 0,
      },
    ])('never leaves a drop on $situation to the browser, which would open the file', async ({ target, attached }) => {
      await theForm(anItem());
      const carrying = { dataTransfer: { types: ['Files'], files: [aPhoto()] } };

      const leftToTheBrowser = fireEvent.drop(target(), carrying);

      expect(leftToTheBrowser).toBe(false);
      await waitFor(() => expect(uploadAttachment).toHaveBeenCalledTimes(attached));
    });

    it.each([
      { situation: 'in no text box', target: () => screen.getByRole('tab', { name: 'Item' }), attached: 1 },
      { situation: 'in the title', target: () => titleBox(), attached: 0 },
    ])('attaches a file pasted with the cursor $situation, and only then', async ({ target, attached }) => {
      await theForm(anItem());

      fireEvent.paste(target(), { clipboardData: { files: [aPhoto()], types: ['Files'], getData: () => '' } });

      await waitFor(() => expect(uploadAttachment).toHaveBeenCalledTimes(attached));
    });
  });

  describe('a file attaches the same way from any tab, and a refusal names why where the person is looking', () => {
    const carrying = (file: File) => ({ dataTransfer: { types: ['Files'], files: [file] } });
    const aNote = () => new File(['just words'], 'notes.zip', { type: 'application/zip' });

    it('+ Attach on the desk line opens the file picker', async () => {
      const user = await theForm();
      const opened = vi.fn();
      screen.getByLabelText('Files to attach').addEventListener('click', opened);

      await user.click(screen.getByRole('button', { name: '+ Attach' }));

      expect(opened).toHaveBeenCalledTimes(1);
    });

    it('a file dropped on the form with the Attachments tab open is attached, as a chip in its list', async () => {
      const upload = heldUpload();
      const user = await theForm(anItem({ id: 'item-1' }));
      await user.click(screen.getByRole('tab', { name: /^Attachments/ }));

      fireEvent.drop(screen.getByRole('dialog'), carrying(aPhoto()));

      const list = within(screen.getByRole('tabpanel', { name: /^Attachments/ }));
      expect(await list.findByText('Attaching…')).toBeVisible();
      await upload.land();
      expect(list.getByRole('link', { name: /photo\.png/ })).toBeVisible();
    });

    it('a file dropped with the Item tab open is attached there, the tab stays on Item, and its line counts the file', async () => {
      const upload = heldUpload();
      await theForm(anItem({ id: 'item-1' }));

      fireEvent.drop(screen.getByRole('dialog'), carrying(aPhoto()));

      expect(await screen.findByRole('button', { name: '1 attachment' })).toBeVisible();
      expect(screen.getByRole('tab', { name: 'Item', selected: true })).toBeVisible();
      await upload.land();
    });

    it('a file pasted with the Attachments tab open is attached', async () => {
      const user = await theForm(anItem({ id: 'item-1' }));
      await user.click(screen.getByRole('tab', { name: /^Attachments/ }));

      fireEvent.paste(screen.getByRole('tab', { name: /^Attachments/ }), {
        clipboardData: { files: [aPhoto()], types: ['Files'], getData: () => '' },
      });

      await waitFor(() => expect(uploadAttachment).toHaveBeenCalledWith(expect.objectContaining({ itemId: 'item-1', file: aPhotoFile })));
    });

    it('a kind of file Cockpit does not accept is refused under the Item tab’s line and under the tab’s list', async () => {
      const user = await theForm(anItem({ id: 'item-1' }));
      const reason = '"notes.zip" is not a kind of file Cockpit accepts.';

      fireEvent.drop(screen.getByRole('dialog'), carrying(aNote()));

      expect(await within(screen.getByRole('tabpanel', { name: 'Item' })).findByRole('alert')).toHaveTextContent(reason);
      await user.click(screen.getByRole('tab', { name: /^Attachments/ }));
      expect(within(screen.getByRole('tabpanel', { name: /^Attachments/ })).getByRole('alert')).toHaveTextContent(reason);
      expect(uploadAttachment).not.toHaveBeenCalled();
    });
  });

  describe('an image that finishes uploading after you have moved on is still handled', () => {
    it('writes the description, docked, with the image’s address while it is still uploading, when the cursor is not in the text', async () => {
      held.itemFormPresentation = 'docked';
      const upload = heldUpload();
      const user = await theForm(anItem());

      await user.upload(imageInput(), aPhoto());

      await waitFor(() =>
        expect(sent()).toContainEqual(
          expect.objectContaining({
            name: 'set_description',
            payload: expect.objectContaining({
              itemId: 'item-1',
              description: `![photo.png](${attachmentUrl(upload.attachmentId())})`,
            }),
          }),
        ),
      );
    });

    // Docked, because that is where a description is written without a Save.
    it.each([
      { situation: 'closed', after: () => (held.openItemId = undefined) },
      { situation: 'switched to another item', after: () => (held.openItemId = 'item-2') },
    ])('attaches it to the original item and writes no description for another when the form is $situation', async ({
      after,
    }) => {
      held.itemFormPresentation = 'docked';
      held.items = [anItem(), anItem({ id: 'item-2', title: 'Part 12' })];
      const upload = heldUpload();
      const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
      const shell = () => (
        <QueryClientProvider client={client}>
          <ItemForm />
        </QueryClientProvider>
      );
      const { rerender } = render(shell());
      await screen.findByLabelText('Title');
      await theEditorHasArrived();
      await userEvent.setup().upload(imageInput(), aPhoto());

      after();
      rerender(shell());
      await upload.land();
      await new Promise((resolve) => setTimeout(resolve, 30));

      expect(uploadAttachment).toHaveBeenCalledWith(expect.objectContaining({ itemId: 'item-1' }));
      const descriptions = sent().filter((change) => change.name === 'set_description');
      expect(descriptions).toEqual([
        expect.objectContaining({ payload: expect.objectContaining({ itemId: 'item-1' }) }),
      ]);
    });
  });

  /** "Open an Item at its source", issue 487. */
  describe('the form says where an item came from and offers the way back to it', () => {
    const link = 'https://teams.example/l/message/1';

    it('names the source and sender, and opens the original in a new tab', async () => {
      await theForm(anItem({ source: 'teams', sender: 'Anna', sourceLink: link }));

      expect(screen.getByText(/From Microsoft Teams - Anna/)).toBeInTheDocument();
      const opener = screen.getByRole('link', { name: 'Open in Microsoft Teams' });
      expect(opener).toHaveAttribute('href', link);
      expect(opener).toHaveAttribute('target', '_blank');
    });

    /** "Take source names out of the shared contract", issue 927. */
    it.each([
      { situation: 'Gmail as "Gmail", never by its id', source: 'gmail', line: 'Gmail - Anna', link: 'Open email', hidden: /\bgmail\b/ },
      { situation: 'a source the Workspace does not name by its id', source: 'notion', line: 'From notion - Anna', link: 'Open in notion', hidden: null },
    ])('names an item from $situation', async ({ source, line, link, hidden }) => {
      await theForm(anItem({ source, sender: 'Anna', sourceLink: 'https://mail.example/1' }));

      expect(screen.getByText(line)).toBeInTheDocument();
      expect(screen.getByRole('link', { name: link })).toBeInTheDocument();
      if (hidden) expect(screen.queryByText(hidden)).toBeNull();
    });

    it('names the app that captured it, and not the protocol it came through', async () => {
      await theForm(anItem({ source: 'mcp', sender: 'Claude' }));

      expect(screen.getByText(/^From Claude$/)).toBeInTheDocument();
      expect(screen.queryByText(/mcp/)).toBeNull();
    });

    it('says nothing for an item of your own', async () => {
      await theForm(anItem({ sender: 'Anna', sourceLink: link }));

      expect(screen.queryByText(/^From /)).toBeNull();
      expect(screen.queryByRole('link')).toBeNull();
    });

    /** "Open Items captured with a pasted Teams message link in Teams", issue 1738. */
    it('shows an item of your own that holds a Teams message link the way back alone, with no From line', async () => {
      const teams = 'https://teams.live.com/l/message/48:notes/1789899944174';
      await theForm(anItem({ description: `call Mieke back ${teams}` }));

      expect(screen.queryByText(/^From /)).toBeNull();
      const opener = screen.getByRole('link', { name: 'Open in Microsoft Teams' });
      expect(opener).toHaveAttribute('href', teams);
      expect(opener).toHaveAttribute('target', '_blank');
    });

    it('shows no line for an item of your own with no link', async () => {
      await theForm(anItem({ description: 'call Mieke back', capturedMessage: null }));

      expect(screen.queryByText(/^From /)).toBeNull();
      expect(screen.queryByRole('link', { name: /^Open in / })).toBeNull();
    });

    it.each([
      { situation: 'a source that never gave a link', sourceLink: null },
      { situation: 'a link that is not a web address', sourceLink: 'javascript:alert(1)' },
    ])('names the source but offers no link for $situation', async ({ sourceLink }) => {
      await theForm(anItem({ source: 'teams' as const, sender: 'Anna', sourceLink }));

      expect(screen.getByText(/From Microsoft Teams - Anna/)).toBeInTheDocument();
      expect(screen.queryByRole('link')).toBeNull();
    });
  });

  describe('the technical record is on a tab of its own, and not on the form', () => {
    it('shows the form first, and the captured message only once Details is asked for', async () => {
      const user = await theForm();

      expect(screen.getByRole('tab', { name: 'Item', selected: true })).toBeInTheDocument();
      expect(screen.queryByText('Ask Novy about part 11')).toBeNull();

      await user.click(screen.getByRole('tab', { name: 'Details' }));

      expect(screen.getByText('Ask Novy about part 11')).toBeVisible();
      // A record, not a control: there is no box to put a cursor in.
      expect(screen.queryByLabelText('Captured message')).toBeNull();
    });

    it('says nothing about a captured message where nothing was captured', async () => {
      const user = await theForm(anItem({ capturedMessage: null }));

      await user.click(screen.getByRole('tab', { name: 'Details' }));

      expect(screen.queryByText('Captured message')).toBeNull();
    });

    it('keeps what was typed on the form while Details is showing', async () => {
      const user = await theForm();

      await user.type(screen.getByLabelText('Title'), ' extra');
      await user.click(screen.getByRole('tab', { name: 'Details' }));
      await user.click(screen.getByRole('tab', { name: 'Item' }));

      expect(screen.getByLabelText('Title')).toHaveValue(`${anItem().title} extra`);
    });

    it('moves between the tabs, in order, with the arrow keys', async () => {
      const user = await theForm();
      expect(screen.getAllByRole('tab').map((one) => one.textContent)).toEqual(['Item', 'Attachments', 'Details', 'Relations', 'Suggestions']);

      screen.getByRole('tab', { name: 'Item' }).focus();
      await user.keyboard('{ArrowRight}{ArrowRight}');

      expect(screen.getByRole('tab', { name: 'Details', selected: true })).toHaveFocus();
    });
  });

  /**
   * "Show the conversation an Item follows in its form" (issue 1706): the
   * section reads the conversation row the Workspace read already carries. What
   * it says of a row is tests/unit/conversationLine.test.ts's.
   */
  describe('the conversation an Item follows is shown under its description', () => {
    const aConversation = (over: Partial<Conversation> = {}): Conversation => ({
      itemId: 'item-1',
      source: 'gmail',
      conversationId: 't-1',
      link: 'https://mail.google.com/mail/?authuser=anna%40example.com#all/t-1',
      lastBy: 'them',
      lastFrom: 'Steven Noels',
      lastAt: new Date(Date.now() - 60 * 60_000).toISOString(),
      lastExcerpt: 'Thursday is tricky, how about Friday?',
      messageCount: 4,
      startedAt: '2026-11-04T09:00:00.000Z',
      withWhom: 'steven@noels.be',
      ...over,
    });

    it('draws who wrote last, Open naming the conversation, the first lines and who it is with', async () => {
      held.conversations = [aConversation()];
      await theForm();

      const section = within(screen.getByRole('region', { name: 'Conversation' }));
      expect(section.getByText(/Steven replied/)).toBeVisible();
      expect(section.getByRole('link', { name: 'Open the latest email in Gmail' })).toHaveAttribute(
        'href',
        'https://mail.google.com/mail/?authuser=anna%40example.com#all/t-1',
      );
      expect(section.getByText('“Thursday is tricky, how about Friday?”')).toBeVisible();
      expect(section.getByText(/^With steven@noels\.be · 4 emails since /)).toBeVisible();
      expect(section.queryByRole('button', { name: /Reply/ })).toBeNull();
    });

    describe('on a phone the form’s Open email goes to the conversation on Gmail’s phone website, and the section adds no second link', () => {
      const phoneAt = 'https://mail.google.com/mail/mu/mp/?authuser=anna%40example.com#cv/All%20Mail/t-1';
      const stored = 'https://mail.google.com/mail/?authuser=anna%40example.com#all/t-1';

      it.each([
        { situation: 'on a phone', mobile: true, href: phoneAt },
        { situation: 'on a computer', mobile: false, href: stored },
        { situation: 'a held copy saved before the declaration, on a phone', mobile: true, undeclared: true, href: stored },
      ])('$situation', async ({ mobile, href, undeclared }) => {
        if (mobile) vi.spyOn(navigator, 'userAgent', 'get').mockReturnValue('Mozilla/5.0 (Linux; Android 14) Chrome/126.0 Mobile Safari/537.36');
        if (!undeclared) {
          held.phoneLinks = {
            gmail: {
              host: 'mail.google.com',
              path: '/mail/mu/mp/',
              mailboxParam: 'authuser',
              conversationFragment: 'cv/All Mail/',
              draftsFragment: 'tl/Drafts',
              notAConversationPrefix: 'message:',
            },
          };
        }
        held.conversations = [aConversation()];
        await theForm(anItem({ source: 'gmail', sender: 'Steven', sourceLink: stored, sourceId: 't-1' }));

        expect(screen.getByRole('link', { name: 'Open email' })).toHaveAttribute('href', href);
        const section = within(screen.getByRole('region', { name: 'Conversation' }));
        expect(section.queryByRole('link')).toBeNull();
        vi.restoreAllMocks();
      });
    });

    it('names LinkedIn and opens the LinkedIn conversation, in the section and beside where the Item came from', async () => {
      const link = 'https://www.linkedin.com/messaging/thread/2-abc/';
      held.conversations = [aConversation({ conversationId: 'linkedin:2-abc', link })];
      await theForm(anItem({ source: 'gmail', sender: 'Steven', sourceLink: 'https://mail.google.com/mail/#all/t-1', sourceId: 't-1' }));

      const section = within(screen.getByRole('region', { name: 'Conversation' }));
      expect(section.getByText('LinkedIn')).toBeVisible();
      expect(section.queryByRole('link')).toBeNull();
      expect(screen.getByRole('link', { name: 'Open in LinkedIn' })).toHaveAttribute('href', link);
      expect(screen.queryByRole('link', { name: 'Open email' })).toBeNull();
    });

    /** "Item form: a story links to its article twice, and a phone wastes space above the text…", issue 2478. */
    describe('the email button opens the conversation as it now stands, and the section repeats no link', () => {
      const cameFrom = 'https://mail.google.com/mail/#all/first';
      const newest = 'https://mail.google.com/mail/#all/t-1';
      const theMail = () => anItem({ source: 'gmail', sender: 'An Peeters', sourceLink: cameFrom });
      const openers = () => within(document.querySelector<HTMLElement>('[data-source-lines]')!).getAllByRole('link');
      const inTheSection = () => within(screen.getByRole('region', { name: 'Conversation' })).queryByRole('link');

      describe.each([
        { device: 'on a computer’s address', userAgent: 'Mozilla/5.0 (X11; Linux x86_64) Chrome/126.0 Safari/537.36' },
        { device: 'on a phone’s address', userAgent: 'Mozilla/5.0 (Linux; Android 14) Chrome/126.0 Mobile Safari/537.36' },
      ])('$device', ({ userAgent }) => {
        beforeEach(() => {
          vi.spyOn(navigator, 'userAgent', 'get').mockReturnValue(userAgent);
        });
        afterEach(() => {
          vi.restoreAllMocks();
        });

        it.each([
          { situation: 'a conversation with two replies', over: { messageCount: 3 }, words: 'Open email', href: newest },
          { situation: 'a draft of yours unsent', over: { draftStarted: true }, words: 'Open draft', href: newest },
          { situation: 'a draft of Claude’s unsent', over: { draftStarted: true, claudeDrafted: true }, words: 'Open draft', href: newest },
          { situation: 'a draft the source has not made yet', over: { draftStarted: true, conversationId: 'draft:1', link: '' }, words: 'Open email', href: cameFrom },
          { situation: 'a conversation with no web address', over: { link: 'javascript:alert(1)' }, words: 'Open email', href: cameFrom },
        ])('$situation', async ({ over, words, href }) => {
          held.conversations = [aConversation({ link: newest, ...over })];
          await theForm(theMail());

          expect(screen.getByText('Gmail - An Peeters')).toBeVisible();
          expect(openers().map((link) => [link.textContent, link.getAttribute('href')])).toEqual([[words, href]]);
          expect(inTheSection()).toBeNull();
        });

        it('opens the email the Item came from where it follows no conversation', async () => {
          await theForm(theMail());

          expect(openers().map((link) => [link.textContent, link.getAttribute('href')])).toEqual([['Open email', cameFrom]]);
        });

        it('opens the newer conversation once a read brings it, with the form open', async () => {
          held.conversations = [aConversation({ link: newest })];
          await theForm(theMail());

          held.conversations = [aConversation({ link: `${newest}-reply`, messageCount: 5 })];
          await theClient.invalidateQueries();

          await waitFor(() => expect(openers()[0]).toHaveAttribute('href', `${newest}-reply`));
        });
      });

      it('opens the email as before while the draft a click asked for is still being made', async () => {
        held.mailboxes = [{ sourceAccountId: 'sa-gmail', connectorId: 'gmail', name: 'anna@example.com' }];
        held.conversations = [aConversation({ link: newest })];
        let answer: ((link: string) => void) | undefined;
        vi.mocked(makeADraft).mockReturnValue(new Promise<string>((resolve) => (answer = resolve)));
        vi.spyOn(window, 'open').mockReturnValue(null);
        const user = await theForm(theMail());

        await user.click(await screen.findByRole('button', { name: 'Reply…' }));

        expect(await screen.findByText(/Draft started/)).toBeInTheDocument();
        expect(openers().map((link) => [link.textContent, link.getAttribute('href')])).toEqual([['Open email', newest]]);
        expect(inTheSection()).toBeNull();
        // Answered before the next case, since the draft being made is remembered for the whole tab.
        answer!(newest);
        await waitFor(() => expect(screen.queryByText(/Draft started/)).toBeNull());
        vi.restoreAllMocks();
      });

      it.each([
        { situation: 'an Item of your own', item: () => anItem() },
        { situation: 'an Item from Teams', item: () => anItem({ source: 'teams', sender: 'Anna', sourceLink: 'https://teams.example/l/1' }) },
      ])('keeps Open in the section for $situation that follows a Gmail conversation', async ({ item }) => {
        held.conversations = [aConversation()];
        await theForm(item());

        expect(inTheSection()).toHaveAccessibleName('Open the latest email in Gmail');
      });
    });

    it('says You wrote where your message came last', async () => {
      held.conversations = [aConversation({ lastBy: 'you', lastFrom: 'Anna Peeters' })];
      await theForm();

      expect(within(screen.getByRole('region', { name: 'Conversation' })).getByText(/You wrote/)).toBeVisible();
    });

    it('draws no section for an Item that follows no conversation, nor for one that another Item follows', async () => {
      held.conversations = [aConversation({ itemId: 'item-2' })];
      await theForm();

      expect(screen.queryByRole('region', { name: 'Conversation' })).toBeNull();
    });

    it('draws no Open where the conversation has no web address to open', async () => {
      held.conversations = [aConversation({ link: 'javascript:alert(1)' })];
      await theForm();

      expect(screen.getByRole('region', { name: 'Conversation' })).toBeVisible();
      expect(screen.queryByRole('link', { name: /Open the latest email/ })).toBeNull();
    });
  });

  /**
   * "Email…'s mailbox menu says it is the From" (issue 1723): the form's own
   * Email… asks which of several mailboxes as the row's menu does; what the
   * menu reads like is EmailButton's, drawn here through the form.
   */
  describe('Write… on the form asks which of several mailboxes under a From heading, each with its source', () => {
    it('opens with From, then each mailbox its name over its source', async () => {
      held.alsoNamed = { outlook: 'Outlook' };
      held.mailboxes = [
        { sourceAccountId: 'sa-gmail', connectorId: 'gmail', name: 'vanhoutte.michael@gmail.com' },
        { sourceAccountId: 'sa-outlook', connectorId: 'outlook', name: 'michael@work.example' },
      ];
      const user = userEvent.setup();
      await theForm();

      await user.click(await screen.findByRole('button', { name: 'Write…' }));

      const asked = await screen.findAllByRole('menuitem');
      expect(screen.getByText('From')).toBeInTheDocument();
      expect(asked.map((one) => one.textContent)).toEqual(['vanhoutte.michael@gmail.comGmail', 'michael@work.exampleOutlook']);
    });
  });

  /**
   * The form offers Write… or Reply… and nothing that makes a child: Email in a new
   * child… is gone from it.
   */
  describe('the form offers Write… or Reply…, never Email in a new child…', () => {
    const WORK = { sourceAccountId: 'sa-work', connectorId: 'gmail', name: 'michael@work.example' };
    const FOLLOWING: Conversation = {
      itemId: 'item-1',
      source: 'gmail',
      conversationId: 't-1',
      link: 'https://mail.google.com/mail/?authuser=anna%40example.com#all/t-1',
      lastBy: 'them',
      lastFrom: 'Steven Noels',
      lastAt: '2026-11-04T09:00:00.000Z',
      lastExcerpt: 'Thursday is tricky, how about Friday?',
      messageCount: 4,
      startedAt: '2026-11-04T09:00:00.000Z',
      withWhom: 'steven@noels.be',
    };

    beforeEach(() => {
      vi.mocked(makeADraft).mockReset();
      vi.mocked(makeADraft).mockReturnValue(new Promise<string>(() => undefined));
      vi.spyOn(window, 'open').mockReturnValue({ location: { href: '' }, opener: {}, close: vi.fn() } as unknown as Window);
    });

    afterEach(() => {
      vi.restoreAllMocks();
      localStorage.clear();
    });

    it('offers Write… alone on an Item following nothing, and asks the mailbox for the draft on that Item', async () => {
      // Answered, so the Item is not left starting a draft for the cases after this one.
      vi.mocked(makeADraft).mockResolvedValue('https://mail.google.com/mail/#drafts');
      held.mailboxes = [WORK];
      const user = await theForm();

      expect(await screen.findByRole('button', { name: 'Write…' })).toBeVisible();
      expect(screen.queryByRole('button', { name: 'Email in a new child…' })).toBeNull();
      expect(screen.queryByRole('button', { name: 'Reply…' })).toBeNull();
      await user.click(screen.getByRole('button', { name: 'Write…' }));

      await waitFor(() => expect(makeADraft).toHaveBeenCalledWith('ws-work', 'item-1', expect.objectContaining({ sourceAccountId: 'sa-work' })));
      expect(vi.mocked(makeADraft).mock.calls[0]![2]).not.toHaveProperty('inNewChild');
    });

    it('offers Write… before Reply… on an Item following a conversation, Write… warning first', async () => {
      held.mailboxes = [WORK];
      held.conversations = [FOLLOWING];
      await theForm();

      const reply = await screen.findByRole('button', { name: 'Reply…' });
      const write = screen.getByRole('button', { name: 'Write…' });
      expect(write.compareDocumentPosition(reply) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
      expect(screen.getByRole('button', { name: 'Stop following' })).toBeVisible();
      expect(screen.queryByRole('button', { name: 'Email in a new child…' })).toBeNull();
    });

    it('offers Stop following beside Reply… on an Item following a conversation, and sends stop_following for the Item', async () => {
      held.mailboxes = [WORK];
      held.conversations = [FOLLOWING];
      const user = await theForm();

      await user.click(await screen.findByRole('button', { name: 'Stop following' }));

      await waitFor(() => expect(sent().map((change) => change.name)).toEqual(['stop_following']));
      expect(sent()[0]).toMatchObject({ payload: { itemId: 'item-1', workspaceId: 'ws-work' } });
    });

    it('offers Follow an email… beside Write… on an Item following nothing, and opens the list for the Item', async () => {
      held.mailboxes = [WORK];
      const user = await theForm();

      const write = await screen.findByRole('button', { name: 'Write…' });
      const follow = screen.getByRole('button', { name: 'Follow an email…' });
      expect(write.compareDocumentPosition(follow) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
      await user.click(follow);

      expect(askToFollowAnEmail).toHaveBeenCalledWith({ workspaceId: 'ws-work', itemId: 'item-1', label: expect.any(String) });
      expect(sent()).toEqual([]);
    });

    it('offers no Follow an email… on an Item that follows one', async () => {
      held.mailboxes = [WORK];
      held.conversations = [FOLLOWING];
      await theForm();

      expect(await screen.findByRole('button', { name: 'Reply…' })).toBeVisible();
      expect(screen.queryByRole('button', { name: 'Follow an email…' })).toBeNull();
    });

    it('offers no Stop following on an Item its connection brought in, which follows through the source’s mark', async () => {
      held.mailboxes = [WORK];
      held.conversations = [FOLLOWING];
      await theForm(anItem({ source: 'gmail' }));

      expect(await screen.findByRole('button', { name: 'Reply…' })).toBeVisible();
      expect(screen.queryByRole('button', { name: 'Stop following' })).toBeNull();
      // A new email would be followed back to the old one by the next check, so it is not offered either.
      expect(screen.queryByRole('button', { name: 'Write…' })).toBeNull();
    });

    it('offers no Stop following on an Item following nothing, or on a finished one', async () => {
      held.mailboxes = [WORK];
      await theForm();
      expect(await screen.findByRole('button', { name: 'Write…' })).toBeVisible();
      expect(screen.queryByRole('button', { name: 'Stop following' })).toBeNull();

      cleanup();
      held.conversations = [FOLLOWING];
      await theForm(anItem({ completedAt: '2026-11-05T09:00:00.000Z' }));
      expect(screen.queryByRole('button', { name: 'Stop following' })).toBeNull();
    });

    it('offers Write… on an Item no Workspace holds yet', async () => {
      held.mailboxes = [WORK];
      await theForm(anItem({ workspaceDecided: false }));

      expect(await screen.findByRole('button', { name: 'Write…' })).toBeVisible();
    });
  });

  /**
   * "Capture append: add to the Item you just captured with an Add to this
   * button" (issue 1640): the additions arrive in the Workspace's snapshot,
   * which is what lets fifty be listed without a read of their own.
   */
  describe('the notes added to an Item are listed under its captured message, oldest first, with when each was added', () => {
    /** A note added to `item-1`. */
    const anAddition = (id: string, message: string, createdAt: string, itemId = 'item-1'): Addition => ({
      id,
      tenantId: 'tenant',
      itemId,
      message,
      createdAt,
    });

    it('lists each note added to the Item under the captured message, oldest first, with when it was added', async () => {
      held.additions = [
        anAddition('addition-2', 'and the tap', '2026-09-18T12:40:00.000Z'),
        anAddition('addition-other', 'not this one', '2026-09-18T12:35:00.000Z', 'item-2'),
        anAddition('addition-1', 'about the boiler', '2026-09-18T12:32:00.000Z'),
      ];
      const user = await theForm(anItem({ createdAt: '2026-09-18T12:00:00.000Z' }), [anItem({ id: 'item-2' })]);

      await user.click(screen.getByRole('tab', { name: 'Details' }));

      const record = within(screen.getByRole('tabpanel', { name: 'Details' }));
      expect(record.getAllByRole('term').map((term) => term.textContent).slice(0, 3)).toEqual([
        'Captured message',
        `Added ${timeOfDayLabel('2026-09-18T12:32:00.000Z')}`,
        `Added ${timeOfDayLabel('2026-09-18T12:40:00.000Z')}`,
      ]);
      expect(record.getAllByRole('definition').map((one) => one.textContent).slice(0, 3)).toEqual([
        'Ask Novy about part 11',
        'about the boiler',
        'and the tap',
      ]);
      expect(record.queryByText('not this one')).toBeNull();
    });

    it('says the day as well for a note added on another day than the Item was captured', async () => {
      held.additions = [anAddition('addition-1', 'about the boiler', '2026-09-20T09:00:00.000Z')];
      const user = await theForm(anItem({ createdAt: '2026-09-18T12:00:00.000Z' }));

      await user.click(screen.getByRole('tab', { name: 'Details' }));

      expect(screen.getByText(`Added ${dateTimeLabel('2026-09-20T09:00:00.000Z')}`)).toBeVisible();
    });

    it('lists all of fifty additions, newest last', async () => {
      held.additions = Array.from({ length: 50 }, (_, at) =>
        anAddition(`addition-${String(at).padStart(2, '0')}`, `note ${at + 1}`, `2026-09-18T13:${String(at).padStart(2, '0')}:00.000Z`),
      );
      const user = await theForm(anItem({ createdAt: '2026-09-18T12:00:00.000Z' }));

      await user.click(screen.getByRole('tab', { name: 'Details' }));

      const notes = within(screen.getByRole('tabpanel', { name: 'Details' }))
        .getAllByRole('definition')
        .map((one) => one.textContent)
        .filter((text) => text?.startsWith('note '));
      expect(notes).toHaveLength(50);
      expect(notes.at(-1)).toBe('note 50');
    });
  });

  /**
   * "See the history of what Cockpit proposed for the Inbox's items" (issue
   * 444): an item's id is what a rewrite-history row identifies it by, since
   * its title is the very thing a rewrite changes - so the form shows it in
   * full, with a way to copy it.
   */
  describe("an item's own id is shown in full, with a way to copy it", () => {
    it('stays off the form until Details is asked for, then shows the id whole and copies exactly it', async () => {
      const user = await theForm();

      const writeText = vi.fn(() => Promise.resolve());
      Object.defineProperty(navigator, 'clipboard', { value: { writeText }, configurable: true });

      expect(screen.queryByText('item-1')).toBeNull();

      await user.click(screen.getByRole('tab', { name: 'Details' }));

      expect(screen.getByText('item-1')).toBeInTheDocument();

      await user.click(screen.getByRole('button', { name: 'Copy' }));

      expect(writeText).toHaveBeenCalledWith('item-1');
    });
  });

  describe('an item that is not there is said to be gone rather than drawn empty', () => {
    it('says so, and offers nothing to save', async () => {
      held.items = [];
      const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
      render(
        <QueryClientProvider client={client}>
          <ItemForm />
        </QueryClientProvider>,
      );

      expect(await screen.findByText('That item is not here any more.')).toBeInTheDocument();
      expect(screen.getByRole('button', { name: 'Save' })).toBeDisabled();
    });

    // The dock is moved to a note the instant it is captured, before the re-read
    // that carries it lands: that beat is "not here yet", not "gone" (found in
    // review).
    it('says it is opening, not gone, for a note just captured while the read that brings it is in flight', async () => {
      held.items = [anItem()];
      const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
      const shell = () => (
        <QueryClientProvider client={client}>
          <ItemForm />
        </QueryClientProvider>
      );
      const { rerender } = render(shell());
      await screen.findByLabelText('Title');

      let arrive: () => void = () => {};
      held.gate = new Promise<void>((resolve) => {
        arrive = resolve;
      });
      held.openItemId = 'item-2';
      held.quietly = true;
      // Not awaited: the refetch is what waits on the gate.
      act(() => {
        void client.invalidateQueries();
      });
      rerender(shell());

      expect(screen.queryByText('That item is not here any more.')).toBeNull();
      expect(screen.getByText('Opening…')).toBeInTheDocument();

      held.items = [anItem(), anItem({ id: 'item-2', title: 'Just captured' })];
      await act(async () => arrive());

      await waitFor(() => expect(titleBox()).toHaveValue('Just captured'));
    });

    // A note that really is gone stays gone: an unrelated refetch of the
    // snapshot - any command, any collaborator's change - must not flicker it
    // back to "Opening…" (found in review).
    it('does not go back to opening on a later re-read, for a note that is really gone', async () => {
      held.items = [anItem()];
      held.openItemId = 'item-2';
      held.quietly = true;
      // As a capture's follow is, docked already; a quiet opening is docked anyway (issue 1110).
      held.itemFormPresentation = 'docked';
      const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
      const shell = () => (
        <QueryClientProvider client={client}>
          <ItemForm />
        </QueryClientProvider>
      );
      render(shell());
      expect(await screen.findByText('That item is not here any more.')).toBeInTheDocument();

      held.gate = new Promise<void>(() => {});
      act(() => {
        void client.invalidateQueries();
      });

      expect(screen.getByText('That item is not here any more.')).toBeInTheDocument();
      expect(screen.queryByText('Opening…')).toBeNull();
    });
  });

  /**
   * The dialog used to size itself to what was inside it, which is what made
   * the editor's arrival visibly shrink the box the instant its fixed
   * twelve-row placeholder was replaced ("Fix the item form's resize jank, and
   * let it be resized", issue 295). What is asked here is that nothing about
   * the frame - its class or its inline size - moves as what is inside it
   * does; that a person can actually drag it to a size and get it back is a
   * real pointer and a real layout, so it is proved in
   * tests/e2e/item-editing.test.ts instead.
   */
  describe('the dialog frame does not react to what is typed or loaded inside it', () => {
    /** The two things that decide how big the dialog is drawn. */
    const frameSize = (dialog: HTMLElement) => ({
      className: dialog.className,
      style: dialog.getAttribute('style'),
    });

    it('is unmoved by the editor arriving, and by a long description typed after', async () => {
      held.items = [anItem()];
      const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
      render(
        <QueryClientProvider client={client}>
          <ItemForm />
        </QueryClientProvider>,
      );
      await screen.findByLabelText('Title');
      const dialog = screen.getByRole('dialog');
      const whileArriving = frameSize(dialog);

      await theEditorHasArrived();
      expect(frameSize(dialog)).toEqual(whileArriving);

      const user = userEvent.setup();
      await user.type(
        descriptionBox(),
        'A description that runs on for a while - well past what the twelve-row placeholder showed before the editor swapped in for it.',
      );
      expect(frameSize(dialog)).toEqual(whileArriving);
    });

    it('opens at the same size for an empty description as for one already written', async () => {
      const sizeOf = async (item: Item) => {
        held.items = [item];
        const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
        render(
          <QueryClientProvider client={client}>
            <ItemForm />
          </QueryClientProvider>,
        );
        await screen.findByLabelText('Title');
        const size = frameSize(screen.getByRole('dialog'));
        cleanup();
        return size;
      };

      expect(await sizeOf(anItem({ description: null }))).toEqual(
        await sizeOf(anItem({ description: 'Tolerances, and the sign-off date' })),
      );
    });
  });

  /**
   * "Let the item's form dock to the side of the screen instead of opening
   * as a dialog" (issue 481). The docked presentation's own non-modality and
   * its resizing are a real pointer and a real layout, so they are proved in
   * tests/e2e/item-editing.test.ts instead; what is asked here is which
   * presentation the form opens at, what pressing the control sends and
   * switches, and that a choice made elsewhere leaves an open form alone.
   */
  describe('the form is centered or docked to the side, an account-wide choice', () => {
    const dockButton = () => screen.getByRole('button', { name: 'Dock' });
    const centerButton = () => screen.getByRole('button', { name: 'Center' });

    it('opens centered where the account has never chosen, offering to dock it', async () => {
      await theForm();

      expect(dockButton()).toBeVisible();
      expect(screen.getByRole('dialog')).toHaveClass('left-1/2');
    });

    // The assistant's column being open does not change how an Item opens: the account's choice is the form's, and Center and Dock are offered.
    it.each([
      { situation: 'the account docks', presentation: 'docked', offers: 'Center', hasSave: false },
      { situation: 'the account centers', presentation: 'centered', offers: 'Dock', hasSave: true },
    ] as const)('with the assistant open, an Item opens as the account chose: $situation', async ({ presentation, offers, hasSave }) => {
      held.chatTakes = 420;
      held.itemFormPresentation = presentation;
      await theForm();

      expect(screen.getByRole('button', { name: offers })).toBeVisible();
      expect(screen.queryByRole('button', { name: offers === 'Dock' ? 'Center' : 'Dock' })).toBeNull();
      expect(screen.queryByRole('button', { name: 'Save' }) !== null).toBe(hasSave);
      expect(held.reportDocked).toHaveBeenLastCalledWith(presentation === 'docked');
    });

    it('with the assistant open, Center draws the form centered at once and sends the choice for the account', async () => {
      held.chatTakes = 420;
      held.itemFormPresentation = 'docked';
      const user = await theForm();

      await user.click(screen.getByRole('button', { name: 'Center' }));

      expect(screen.getByRole('button', { name: 'Dock' })).toBeVisible();
      expect(screen.getByRole('dialog')).toHaveClass('left-1/2');
      await waitFor(() => expect(sent().map((change) => change.name)).toEqual(['set_item_form_presentation']));
      expect(sent()[0]).toMatchObject({ payload: { presentation: 'centered' } });
    });

    // "Assistant: ... take you there" (issue 2408): the assistant refuses a move that would lose what a centered form holds, and asks the form at the moment of the move.
    describe('says whether it holds changes only Save would write, for the assistant to ask before it moves the screen', () => {
      const holds = () => (held.reportUnsaved.mock.calls.findLast(([read]) => read !== null)![0] as () => boolean)();

      it.each([
        { situation: 'centered, nothing typed', presentation: 'centered', typed: false, holding: false },
        { situation: 'centered, a title typed', presentation: 'centered', typed: true, holding: true },
        { situation: 'docked, a title typed, which is saved as it goes', presentation: 'docked', typed: true, holding: false },
      ] as const)('$situation: $holding', async ({ presentation, typed, holding }) => {
        held.chatTakes = 420;
        held.itemFormPresentation = presentation;
        const user = await theForm();
        expect(holds()).toBe(false);

        if (typed) await user.type(titleBox(), ' now');

        expect(holds()).toBe(holding);
      });

      it('is asked at the moment, not as of the last render, and is no longer so once typed back', async () => {
        const user = await theForm();

        await user.type(titleBox(), 'x');
        expect(holds()).toBe(true);
        await user.type(titleBox(), '{Backspace}');

        expect(holds()).toBe(false);
      });

      it('is no longer so once the form is Docked, which saves what was typed', async () => {
        const user = await theForm();
        await user.type(titleBox(), ' now');
        expect(holds()).toBe(true);

        await user.click(screen.getByRole('button', { name: 'Dock' }));

        await waitFor(() => expect(holds()).toBe(false));
      });

      it('is never so on a phone, whose page the chat does not cover', async () => {
        await atWidth(500, async () => {
          const user = await thePhonePage();
          await user.type(titleBox(), ' now');
          expect(holds()).toBe(false);
        });
      });

      it('stops being asked once the form is gone', async () => {
        await theForm();

        cleanup();

        expect(held.reportUnsaved).toHaveBeenLastCalledWith(null);
      });
    });

    // "Let the item's form dock to the side of the screen instead of opening as a dialog" (issue 481): the rows
    // only follow a form that is really docked, so it says so - and says so no
    // longer once it is not, whether centered, too narrow to dock, or gone.
    it('tells the rows it is docked, and that it no longer is once it is gone', async () => {
      held.itemFormPresentation = 'docked';
      await theForm();

      expect(held.reportDocked).toHaveBeenLastCalledWith(true);

      cleanup();

      expect(held.reportDocked).toHaveBeenLastCalledWith(false);
    });

    // A switch that is not a click on a row - a capture moving the dock - must
    // leave the keyboard in the box the person is typing in.
    it('takes the keyboard for the title, unless a docked form was opened keeping it where it is', async () => {
      held.itemFormPresentation = 'docked';
      await theForm();
      expect(titleBox()).toHaveFocus();

      cleanup();
      held.quietly = true;
      await theForm();
      expect(titleBox()).not.toHaveFocus();
    });

    // Centering it is a switch to a modal dialog, which mounts its content
    // afresh: the keyboard has to go into it the ordinary way then, or it is
    // left outside a dialog that has hidden the page (found in review).
    it('takes the keyboard for the title once a quietly opened form is centered', async () => {
      held.itemFormPresentation = 'docked';
      held.quietly = true;
      const user = await theForm();
      expect(titleBox()).not.toHaveFocus();

      await user.click(centerButton());

      await waitFor(() => expect(titleBox()).toHaveFocus());
    });

    // J and K in the Inbox open the form this way (issue 1110): docked for that
    // opening, the account's centered choice left unwritten.
    it('opens docked, and writes no choice, where the account centers it', async () => {
      held.quietly = true;
      await theForm();

      expect(held.reportDocked).toHaveBeenCalledWith(true);
      expect(centerButton()).toBeInTheDocument();
      expect(held.send).not.toHaveBeenCalledWith(expect.objectContaining({ name: 'set_item_form_presentation' }));
    });

    it('tells the rows nothing is docked while the form is centered', async () => {
      await theForm();

      expect(held.reportDocked).not.toHaveBeenCalledWith(true);
    });

    it('opens docked where the account has chosen it, offering to center it', async () => {
      held.itemFormPresentation = 'docked';
      const user = await theForm();

      expect(centerButton()).toBeVisible();
      expect(screen.getByRole('dialog')).toHaveClass('right-0');
      // Still the same form otherwise - the fields are #480's own component,
      // reused rather than reproven.
      await user.type(descriptionBox(), 'Tolerances');
      expect(descriptionBox()).toHaveValue('Tolerances');
    });

    it('docking sends the choice account-wide, and switches this open form at once', async () => {
      const user = await theForm();

      await user.click(dockButton());

      expect(sent()).toContainEqual(
        expect.objectContaining({
          name: 'set_item_form_presentation',
          payload: expect.objectContaining({ workspaceId: 'account', presentation: 'docked' }),
        }),
      );
      expect(centerButton()).toBeVisible();
      expect(screen.getByRole('dialog')).toHaveClass('right-0');
    });

    it('centering switches an open docked form back, the same way', async () => {
      held.itemFormPresentation = 'docked';
      const user = await theForm();

      await user.click(centerButton());

      expect(sent()).toContainEqual(
        expect.objectContaining({
          name: 'set_item_form_presentation',
          payload: expect.objectContaining({ presentation: 'centered' }),
        }),
      );
      expect(dockButton()).toBeVisible();
      expect(screen.getByRole('dialog')).toHaveClass('left-1/2');
    });

    // Against the live account this inverts: a choice made from another
    // device or tab while this form is open must not move it - only a press
    // on this form's own control does that (the case above).
    // Following a docked form to another row remounts it: the presentation
    // this open form was locked to must survive that, where the snapshot the
    // new one would re-read may not yet carry a choice just made - which drew
    // the next item's form centered and modal (found in CI, "Let the item's form dock to the side of
    // the screen instead of opening as a dialog", issue 481).
    it('stays docked when it is swapped to another item, whatever the snapshot says by then', async () => {
      held.items = [anItem(), anItem({ id: 'item-2', title: 'Part 12' })];
      held.itemFormPresentation = 'docked';
      const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
      const shell = () => (
        <QueryClientProvider client={client}>
          <ItemForm />
        </QueryClientProvider>
      );
      const { rerender } = render(shell());
      await screen.findByLabelText('Title');
      expect(centerButton()).toBeVisible();

      held.itemFormPresentation = 'centered';
      held.openItemId = 'item-2';
      rerender(shell());

      await waitFor(() => expect(titleBox()).toHaveValue('Part 12'));
      expect(centerButton()).toBeVisible();
      expect(screen.getByRole('dialog')).toHaveClass('right-0');
    });

    it('is not locked to a choice reverting itself after the form has closed', async () => {
      held.items = [anItem()];
      const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
      const shell = () => (
        <QueryClientProvider client={client}>
          <ItemForm />
        </QueryClientProvider>
      );
      let refuse: (reason: Error) => void = () => {};
      held.send.mockImplementation(((change: { name: string }) =>
        change.name === 'set_item_form_presentation'
          ? new Promise((_, reject) => {
              refuse = reject;
            })
          : Promise.resolve({ ok: true as const, applied: true })) as unknown as () => Promise<{
        ok: true;
        applied: boolean;
      }>);
      const user = userEvent.setup();
      const { rerender } = render(shell());
      await screen.findByLabelText('Title');

      await user.click(dockButton());
      held.openItemId = undefined;
      rerender(shell());
      await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
      await act(async () => refuse(new Error('Too many requests')));

      // The account moved on elsewhere in the meantime.
      held.itemFormPresentation = 'docked';
      held.openItemId = 'item-1';
      rerender(shell());

      await screen.findByLabelText('Title');
      expect(centerButton()).toBeVisible();
    });

    it('reads the account afresh for the next form, once none is open', async () => {
      held.items = [anItem()];
      held.itemFormPresentation = 'docked';
      const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
      const shell = () => (
        <QueryClientProvider client={client}>
          <ItemForm />
        </QueryClientProvider>
      );
      const { rerender } = render(shell());
      await screen.findByLabelText('Title');
      expect(centerButton()).toBeVisible();

      held.openItemId = undefined;
      rerender(shell());
      await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
      held.itemFormPresentation = 'centered';
      held.openItemId = 'item-1';
      rerender(shell());

      await screen.findByLabelText('Title');
      expect(dockButton()).toBeVisible();
    });

    it('a choice made elsewhere does not move a form already open', async () => {
      held.items = [anItem()];
      const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
      const shell = () => (
        <QueryClientProvider client={client}>
          <ItemForm />
        </QueryClientProvider>
      );
      const { rerender } = render(shell());
      await screen.findByLabelText('Title');
      expect(dockButton()).toBeVisible();

      // The account's choice moves underneath, alongside a change to the item
      // itself - proof that the new snapshot was actually read, not only that
      // nothing happened to be re-rendered.
      held.items = [anItem({ title: 'Renamed elsewhere' })];
      held.itemFormPresentation = 'docked';
      rerender(shell());

      await waitFor(() => expect(screen.getByRole('heading')).toHaveTextContent('Renamed elsewhere'));
      expect(dockButton()).toBeVisible();
    });
  });

  /**
   * "Save a docked item's fields as you finish them, not behind one Save
   * button" (issue 483). A commit landing against an item changed elsewhere
   * reuses the batched Save's own refusal (`a save that did not land keeps the
   * form open`), so only its being reached from here is asked.
   */
  describe('a docked form writes each field as it is finished, not behind one Save', () => {
    const dueDateBox = () => screen.getByLabelText('Due date');
    const dockedForm = async (item: Item = anItem(), withUndo = false) => {
      held.itemFormPresentation = 'docked';
      return theForm(item, [], withUndo);
    };

    it.each([
      {
        situation: 'the title, on leaving it',
        item: anItem(),
        finish: async (user: ReturnType<typeof userEvent.setup>) => {
          await user.type(titleBox(), ' now');
          expect(held.send).not.toHaveBeenCalled();
          await user.tab();
        },
        expected: 'set_title',
      },
      {
        situation: 'the description, on leaving it',
        item: anItem(),
        finish: async (user: ReturnType<typeof userEvent.setup>) => {
          await user.type(descriptionBox(), 'Notes');
          expect(held.send).not.toHaveBeenCalled();
          await user.tab();
        },
        expected: 'set_description',
      },
      {
        situation: 'the priority, the moment one is picked',
        item: anItem(),
        finish: async (user: ReturnType<typeof userEvent.setup>) =>
          user.click(priorityFlag('High')),
        expected: 'set_priority',
      },
      {
        situation: 'the due date, the moment a shortcut is pressed',
        item: anItem(),
        finish: async (user: ReturnType<typeof userEvent.setup>) =>
          user.click(screen.getByRole('button', { name: 'Today' })),
        expected: 'set_due_date',
      },
      {
        situation: 'the due date, the moment a day is picked',
        item: anItem(),
        finish: async () => {
          fireEvent.change(dueDateBox(), { target: { value: '2026-10-01' } });
        },
        expected: 'set_due_date',
      },
      {
        situation: 'the due date, the moment ✕ clears it',
        item: anItem({ dueDate: '2026-09-30' }),
        finish: async (user: ReturnType<typeof userEvent.setup>) =>
          user.click(screen.getByRole('button', { name: 'Clear the due date' })),
        expected: 'set_due_date',
      },
      {
        situation: 'the status, the moment one is picked',
        item: anItem(),
        finish: async (user: ReturnType<typeof userEvent.setup>) => {
          await pickStatus(user, 'In progress');
        },
        expected: 'set_started',
      },
    ])('writes $situation, and only that field', async ({ item, finish, expected }) => {
      const user = await dockedForm(item);

      await finish(user);

      await waitFor(() => expect(sent().map((change) => change.name)).toEqual([expected]));
      expect(held.close).not.toHaveBeenCalled();
    });

    it('sends nothing for a field left as it was, and never resends one already written', async () => {
      const user = await dockedForm();

      await user.type(titleBox(), ' now');
      await user.tab();
      await waitFor(() => expect(held.send).toHaveBeenCalledTimes(1));

      // Into the description and out again untouched, then the title again.
      await user.click(descriptionBox());
      await user.tab();
      await user.click(titleBox());
      await user.tab();
      expect(held.send).toHaveBeenCalledTimes(1);

      await user.type(descriptionBox(), 'Notes');
      await user.tab();

      await waitFor(() => expect(held.send).toHaveBeenCalledTimes(2));
      expect(sent().map((change) => change.name)).toEqual(['set_title', 'set_description']);
    });

    it('has a Close and no Save or Cancel, and closing keeps what is still in a box', async () => {
      await dockedForm();
      expect(screen.queryByRole('button', { name: 'Save' })).toBeNull();
      expect(screen.queryByRole('button', { name: 'Cancel' })).toBeNull();
      expect(screen.getByRole('button', { name: 'Close' })).toBeVisible();

      // The cursor is still in the box when the form goes - the back button,
      // or another item opening in its place, blurs nothing.
      fireEvent.change(titleBox(), { target: { value: 'Typed, cursor still there' } });
      cleanup();

      await waitFor(() => expect(sent().map((change) => change.name)).toEqual(['set_title']));
      expect(sent()[0]).toMatchObject({ payload: { title: 'Typed, cursor still there' } });
    });

    it('writes what was already typed the moment the form is docked', async () => {
      const user = await theForm();
      await user.type(titleBox(), ' now');
      expect(held.send).not.toHaveBeenCalled();

      await user.click(screen.getByRole('button', { name: 'Dock' }));

      await waitFor(() =>
        expect(sent().map((change) => change.name).sort()).toEqual([
          'set_item_form_presentation',
          'set_title',
        ]),
      );
    });

    it('keeps the bar offering an undo clear of the form, for as long as the form is docked', async () => {
      await dockedForm();
      const cleared = () => document.documentElement.style.getPropertyValue('--docked-form-w');

      expect(cleared()).toMatch(/^\d+px$/);

      cleanup();
      expect(cleared()).toBe('');
    });

    it('writes nothing on Dock when the choice itself is refused, and keeps saying so', async () => {
      const user = await theForm();
      await user.type(titleBox(), ' now');
      held.send.mockImplementation(((change: { name: string }) =>
        change.name === 'set_item_form_presentation'
          ? Promise.reject(new Error('Too many requests'))
          : Promise.resolve({ ok: true as const, applied: true })) as unknown as () => Promise<{
        ok: true;
        applied: boolean;
      }>);

      await user.click(screen.getByRole('button', { name: 'Dock' }));

      expect(await screen.findByRole('alert')).toHaveTextContent('Too many requests');
      await new Promise((resolve) => setTimeout(resolve, 50));
      expect(sent().map((change) => change.name)).toEqual(['set_item_form_presentation']);
      expect(screen.getByRole('alert')).toHaveTextContent('Too many requests');
      expect(screen.getByRole('button', { name: 'Save' })).toBeVisible();
    });

    it.each([
      {
        situation: 'the Close button',
        close: async (user: ReturnType<typeof userEvent.setup>) =>
          user.click(screen.getByRole('button', { name: 'Close' })),
      },
      {
        situation: 'Escape',
        close: async (user: ReturnType<typeof userEvent.setup>) => user.keyboard('{Escape}'),
      },
    ])('$situation stays open while what was typed cannot be written, and leaves on the second press', async ({ close }) => {
      const user = await dockedForm();
      await user.type(titleBox(), ' now');
      held.send.mockRejectedValue(new Error('offline'));

      await close(user);

      expect(await screen.findByRole('alert')).toHaveTextContent(/offline.*Close again/);
      expect(held.close).not.toHaveBeenCalled();
      expect(titleBox()).toHaveValue('Part 11 now');

      await close(user);

      await waitFor(() => expect(held.close).toHaveBeenCalledTimes(1));
    });

    it('does not take a second press, made while the first is still waiting on its write, for the one that leaves', async () => {
      const user = await dockedForm();
      await user.type(titleBox(), ' now');
      const waiting: ((error: Error) => void)[] = [];
      held.send.mockImplementation((() =>
        new Promise((_, reject) => {
          waiting.push(reject);
        })) as unknown as () => Promise<{ ok: true; applied: boolean }>);

      fireEvent.click(screen.getByRole('button', { name: 'Close' }));
      fireEvent.click(screen.getByRole('button', { name: 'Close' }));
      await waitFor(() => expect(waiting).toHaveLength(1));
      waiting.forEach((fail) => fail(new Error('offline')));

      expect(await screen.findByRole('alert')).toHaveTextContent(/offline.*Close again/);
      expect(held.close).not.toHaveBeenCalled();
      expect(held.send).toHaveBeenCalledTimes(1);
    });

    it('warns again for a later refusal, once an earlier one has cleared', async () => {
      const user = await dockedForm();
      await user.type(titleBox(), ' now');
      held.send.mockRejectedValue(new Error('offline'));
      await user.click(screen.getByRole('button', { name: 'Close' }));
      expect(await screen.findByRole('alert')).toHaveTextContent(/Close again/);

      held.send.mockResolvedValue({ ok: true as const, applied: true });
      await user.type(titleBox(), '!');
      await user.tab();
      await waitFor(() => expect(screen.queryByRole('alert')).toBeNull());

      held.send.mockRejectedValue(new Error('offline'));
      await user.click(priorityFlag('High'));
      expect(await screen.findByRole('alert')).toHaveTextContent('offline');
      await user.click(screen.getByRole('button', { name: 'Close' }));

      await waitFor(() => expect(screen.getByRole('alert')).toHaveTextContent(/Close again/));
      expect(held.close).not.toHaveBeenCalled();
    });

    it('keeps saying a write did not land while that field is still unwritten, whatever else is written', async () => {
      const user = await dockedForm();
      held.send.mockResolvedValueOnce({ ok: true as const, applied: false });
      await user.click(priorityFlag('High'));
      expect(await screen.findByRole('alert')).toHaveTextContent(/changed somewhere else/);

      await user.type(titleBox(), ' now');
      await user.tab();

      await waitFor(() =>
        expect(sent().map((change) => change.name)).toEqual(['set_priority', 'set_title']),
      );
      expect(screen.getByRole('alert')).toHaveTextContent(/changed somewhere else/);
    });

    it('offers the way back at the gesture, and an undo waits for a write still in flight', async () => {
      const user = await dockedForm(anItem({ title: 'A' }), true);
      let land!: () => void;
      held.send.mockImplementationOnce(
        () =>
          new Promise((resolve) => {
            land = () => resolve({ ok: true as const, applied: true });
          }),
      );
      await user.type(titleBox(), ' B');
      await user.tab();
      await waitFor(() => expect(held.send).toHaveBeenCalledTimes(1));

      // Offered while the write is still out, which is the gesture.
      const undo = await screen.findByText('Undo');
      fireEvent.click(undo);
      await new Promise((resolve) => setTimeout(resolve, 50));
      expect(held.send).toHaveBeenCalledTimes(1);

      land();

      await waitFor(() => expect(held.send).toHaveBeenCalledTimes(2));
      expect(sent().map((change) => change.name)).toEqual(['set_title', 'set_title']);
      expect(sent()[1]).toMatchObject({ payload: { title: 'A' } });
      await waitFor(() => expect(screen.queryByText('Undo')).toBeNull());
      expect(titleBox()).toHaveValue('A');
    });

    it('takes a chosen reading as one write of both texts, and one thing to undo', async () => {
      const READINGS = [
        { title: 'Call Jan', description: 'Ring Jan.', meaning: "'jan' is a person's name" },
        { title: 'Call in January', description: 'Ring in January.', meaning: "'jan' is a month" },
      ];
      const user = await dockedForm(
        anItem({ title: 'Call Jan', description: 'Mine already', readings: READINGS }),
        true,
      );

      await user.click(screen.getByRole('button', { name: /Call in January/ }));

      await waitFor(() =>
        expect(sent().map((change) => change.name)).toEqual(['set_title', 'set_description']),
      );
      expect(await screen.findByText('Changed the title and the description')).toBeVisible();
    });

    describe('the status is written as it is picked', () => {
      it('draws no Type field, with Status, Priority and Due date where they were', async () => {
        await dockedForm(anItem(), true);

        expect(screen.queryByLabelText('Type')).toBeNull();
        expect(statusChip()).toBeVisible();
        expect(screen.getByRole('button', { name: 'Today' })).toBeVisible();
        expect(priorityFlag('High')).toBeVisible();
      });

      it('writes a status at once, and undoes it', async () => {
        const user = await dockedForm(anItem(), true);

        await pickStatus(user, 'Done');

        await waitFor(() => expect(sent().map((change) => change.name)).toEqual(['set_done']));
        const undo = await screen.findByText('Undo');
        held.send.mockClear();
        fireEvent.click(undo);

        await waitFor(() => expect(sent()[0]).toMatchObject({ name: 'set_done', payload: { done: false } }));
        await waitFor(() => expect(statusChip()).toHaveTextContent('To do'));
      });

      it('undoes Done naming the run it ended, and names none where the item had no run', async () => {
        const RUN = '018f0000-0000-7000-8000-000000000071';
        for (const [run, named] of [[{ id: RUN, itemId: 'item-1' }, RUN], [undefined, undefined]] as const) {
          held.agentRuns = run ? [run] : [];
          held.send.mockClear();
          const user = await dockedForm(anItem(), true);

          await pickStatus(user, 'Done');
          await waitFor(() => expect(sent().map((change) => change.name)).toEqual(['set_done']));
          const undo = await screen.findByText('Undo');
          held.send.mockClear();
          fireEvent.click(undo);

          await waitFor(() => expect(sent()[0]).toMatchObject({ name: 'set_done', payload: { done: false } }));
          expect((sent()[0] as unknown as { payload: { reopensRunId?: string } }).payload.reopensRunId).toBe(named);
          cleanup();
        }
      });

      it('starts an item at once, and undoes it to To do', async () => {
        const user = await dockedForm(anItem(), true);

        await pickStatus(user, 'In progress');

        await waitFor(() => expect(sent().map((change) => change.name)).toEqual(['set_started']));
        expect(sent()[0]).toMatchObject({ payload: { started: true } });
        const undo = await screen.findByText('Undo');
        held.send.mockClear();
        fireEvent.click(undo);

        await waitFor(() => expect(sent().map((change) => change.name)).toEqual(['set_started']));
        expect(sent()[0]).toMatchObject({ payload: { started: false } });
        await waitFor(() => expect(statusChip()).toHaveTextContent('To do'));
      });

      it('undoes finishing an item in progress back to In progress, leaving its start time alone', async () => {
        const user = await dockedForm(anItem({ startedAt: '2026-09-01T08:00:00.000Z' }), true);

        await pickStatus(user, 'Done');
        await waitFor(() => expect(sent().map((change) => change.name)).toEqual(['set_done']));
        const undo = await screen.findByText('Undo');
        held.send.mockClear();
        fireEvent.click(undo);

        await waitFor(() => expect(sent().map((change) => change.name)).toEqual(['set_done']));
        expect(sent()[0]).toMatchObject({ payload: { done: false } });
        await waitFor(() => expect(statusChip()).toHaveTextContent('In progress'));
      });

      it('moves an Item to another stage at once, and undoes it back to the stage it was in (issue 1895)', async () => {
        const SCREENING = '018f0000-0000-7000-8000-0000000000a1';
        const INTERVIEW = '018f0000-0000-7000-8000-0000000000a2';
        held.panels = [{ ...aPanelNamed('p-jobs', 'Job search'), stageListId: 'list-jobs' }];
        held.filings = [{ panelId: 'p-jobs', itemId: 'item-1', position: 0 }];
        held.stageLists = [
          { id: 'list-jobs', stages: [{ id: SCREENING, name: 'Screening', deleted: false }, { id: INTERVIEW, name: 'Interview', deleted: false }] },
        ];
        const user = await dockedForm(anItem({ startedAt: '2026-09-01T08:00:00.000Z', stageId: SCREENING }), true);

        await pickStatus(user, 'Interview');
        await waitFor(() => expect(sent().map((change) => change.name)).toEqual(['set_started']));
        expect(sent()[0]).toMatchObject({ payload: { started: true, stageId: INTERVIEW } });
        const undo = await screen.findByText('Undo');
        held.send.mockClear();
        fireEvent.click(undo);

        await waitFor(() => expect(sent().map((change) => change.name)).toEqual(['set_started']));
        expect(sent()[0]).toMatchObject({ payload: { started: true, stageId: SCREENING } });
        await waitFor(() => expect(statusChip()).toHaveTextContent('Screening'));
      });

      it('says the status change failed, and shows the status the item holds, when the second of two is refused', async () => {
        const user = await dockedForm(anItem({ completedAt: '2026-09-01T08:00:00.000Z' }), true);
        held.send
          .mockResolvedValueOnce({ ok: true as const, applied: true })
          .mockRejectedValueOnce(new Error('Too many requests'));

        await pickStatus(user, 'In progress');

        await waitFor(() =>
          expect(screen.getByRole('alert')).toHaveTextContent(/The status change failed.*Too many requests/),
        );
        expect(sent().map((change) => change.name)).toEqual(['set_done', 'set_started']);
        expect(statusChip()).toHaveTextContent('To do');
        // Offered at the gesture, so it is taken back when the status as a whole did not land.
        await waitFor(() => expect(screen.queryByText('Undo')).toBeNull());
      });
    });

    describe('and every write can be undone right after, and only right after', () => {
      it('puts the previous value back, in the item and in the box', async () => {
        const user = await dockedForm(anItem({ title: 'Part 11' }), true);
        await user.clear(titleBox());
        await user.type(titleBox(), 'Part 12');
        await user.tab();
        const undo = await screen.findByText('Undo');
        held.send.mockClear();

        fireEvent.click(undo);

        await waitFor(() => expect(sent().map((change) => change.name)).toEqual(['set_title']));
        expect(sent()[0]).toMatchObject({ payload: { title: 'Part 11' } });
        await waitFor(() => expect(titleBox()).toHaveValue('Part 11'));
      });

      it('puts a priority back to none, not to whatever it was last shown as', async () => {
        const user = await dockedForm(anItem({ priority: null }), true);
        await user.click(priorityFlag('High'));
        const undo = await screen.findByText('Undo');
        held.send.mockClear();

        fireEvent.click(undo);

        await waitFor(() => expect(sent().map((change) => change.name)).toEqual(['set_priority']));
        expect(sent()[0]).toMatchObject({ payload: { priority: null } });
        await waitFor(() => expect(priorityFlag('High')).toHaveAttribute('aria-pressed', 'false'));
      });

      it('says so, and leaves the box alone, where the item changed elsewhere in the meantime', async () => {
        const user = await dockedForm(anItem({ title: 'Part 11' }), true);
        await user.type(titleBox(), ' now');
        await user.tab();
        const undo = await screen.findByText('Undo');
        held.send.mockResolvedValueOnce({ ok: true as const, applied: false });

        fireEvent.click(undo);

        expect(await screen.findByText(/changed somewhere else/)).toBeVisible();
        expect(titleBox()).toHaveValue('Part 11 now');
      });

      it('stops being offered once the bar has gone', async () => {
        vi.useFakeTimers({ shouldAdvanceTime: true });
        try {
          const user = await dockedForm(anItem(), true);
          await user.click(priorityFlag('Low'));
          expect(await screen.findByText('Undo')).toBeVisible();

          await act(async () => {
            vi.advanceTimersByTime(THE_BAR_LASTS_MS);
          });

          expect(screen.queryByText('Undo')).toBeNull();
        } finally {
          vi.useRealTimers();
        }
      });
    });

    describe('and a write that did not land says so, and offers nothing to undo', () => {
      it.each([
        {
          situation: 'the item changed elsewhere',
          answer: () => held.send.mockResolvedValueOnce({ ok: true as const, applied: false }),
          said: /changed somewhere else/,
        },
        {
          situation: 'the server refused it',
          answer: () => held.send.mockRejectedValueOnce(new Error('Too many requests')),
          said: /Too many requests/,
        },
      ])('$situation', async ({ answer, said }) => {
        const user = await dockedForm(anItem(), true);
        answer();

        await user.click(priorityFlag('High'));

        expect(await screen.findByRole('alert')).toHaveTextContent(said);
        // Offered at the gesture, so it is taken back when the answer is the refusal.
        await waitFor(() => expect(screen.queryByText('Undo')).toBeNull());
      });
    });
  });

  /**
   * "Item categories: an Item can't be given a category" (issue 1997): the chip right after Status, opening the
   * picker. What the picker suggests is tests/unit/categories.test.ts; what is asked here is what the chip says and
   * when its choice is sent.
   */
  describe('the Category chip after Status says the category and sends what is picked, at once docked and on Save otherwise', () => {
    const categoryChip = (name: string) => screen.findByRole('button', { name });
    const pickTyped = async (user: ReturnType<typeof userEvent.setup>, chip: string, typed: string) => {
      await user.click(await categoryChip(chip));
      await user.type(await screen.findByLabelText('Category'), `${typed}{Enter}`);
    };

    it.each([
      { situation: 'no category', category: null, reads: 'Category', look: 'text-ink-faint' },
      { situation: 'Natuur', category: 'Natuur', reads: 'Natuur', look: 'text-accent-deep' },
    ])('with $situation it reads $reads, right after Status', async ({ category, reads, look }) => {
      await theForm(anItem({ category }));

      const chip = await categoryChip(reads);
      expect(chip).toHaveTextContent(`${reads}▾`);
      expect(chip).toHaveClass(look);
      const line = within(screen.getByRole('group', { name: 'Fields' })).getAllByRole('button');
      expect(line.indexOf(chip)).toBe(line.findIndex((button) => button.getAttribute('title') === 'Status') + 1);
    });

    it('in the modal, holds Natuur until Save, as Status is', async () => {
      const user = await theForm(anItem());

      await pickTyped(user, 'Category', 'Natuur');
      expect(await categoryChip('Natuur')).toBeVisible();
      expect(held.send).not.toHaveBeenCalled();
      await user.click(screen.getByRole('button', { name: 'Save' }));

      await waitFor(() => expect(held.close).toHaveBeenCalledTimes(1));
      expect(sent()).toEqual([expect.objectContaining({ name: 'set_item_category', payload: expect.objectContaining({ itemId: 'item-1', category: 'Natuur' }) })]);
    });

    it('docked, sends Natuur at once', async () => {
      held.itemFormPresentation = 'docked';
      const user = await theForm(anItem());

      await pickTyped(user, 'Category', 'Natuur');

      await waitFor(() =>
        expect(sent()).toEqual([expect.objectContaining({ name: 'set_item_category', payload: expect.objectContaining({ category: 'Natuur' }) })]),
      );
    });

    it('No category sends none', async () => {
      const user = await theForm(anItem({ category: 'Natuur' }));

      await user.click(await categoryChip('Natuur'));
      await user.click(await screen.findByRole('button', { name: 'No category' }));
      await user.click(screen.getByRole('button', { name: 'Save' }));

      await waitFor(() => expect(held.close).toHaveBeenCalledTimes(1));
      expect(sent()).toEqual([expect.objectContaining({ name: 'set_item_category', payload: expect.objectContaining({ category: null }) })]);
    });

    it('suggests the categories of the Items on its Panels, from what the tab holds', async () => {
      held.dashboards = [{ id: 'd1', name: 'Work' }];
      held.panels = [aPanelNamed('p-quiz', 'Quiz')];
      const other = anItem({ id: 'item-2', title: 'Hoeken van een driehoek', category: 'Wiskunde' });
      held.filings = [
        { panelId: 'p-quiz', itemId: 'item-1', position: 0 },
        { panelId: 'p-quiz', itemId: 'item-2', position: 1 },
      ];
      const user = await theForm(anItem(), [other]);

      await user.click(await categoryChip('Category'));
      await user.click(await screen.findByRole('button', { name: /^Wiskunde/ }));
      await user.click(screen.getByRole('button', { name: 'Save' }));

      await waitFor(() => expect(held.close).toHaveBeenCalledTimes(1));
      expect(sent()).toEqual([expect.objectContaining({ name: 'set_item_category', payload: expect.objectContaining({ category: 'Wiskunde' }) })]);
    });

    it('on a phone, sits among the chips, right after Status, and is sent on Save', async () => {
      await atWidth(390, async () => {
        const user = await thePhonePage(anItem());

        const chip = await categoryChip('Category');
        const chips = within(screen.getByRole('group', { name: 'Fields' })).getAllByRole('button');
        expect(chips.indexOf(chip)).toBe(1);
        await pickTyped(user, 'Category', 'Natuur');
        expect(held.send).not.toHaveBeenCalled();
        await user.click(screen.getByRole('button', { name: 'Save' }));

        await screen.findByRole('button', { name: 'Close' });
        expect(sent()).toEqual([expect.objectContaining({ name: 'set_item_category', payload: expect.objectContaining({ category: 'Natuur' }) })]);
      });
    });
  });

  /**
   * "Item colour: an Item can't carry a mark of your own" (issue 2152): the chip right after Category, opening the
   * eight swatches. What the swatches are is tests/unit/components/ItemRow.test.tsx's; what is asked here is what the
   * chip says, where it sits, and when its choice is sent.
   */
  describe('the Colour chip after Category says the colour and sends what is picked, at once docked and on Save otherwise', () => {
    const colourChip = (name: string) => screen.findByRole('button', { name });
    const categoryChipButton = () => screen.findByRole('button', { name: 'Category' });
    const swatch = async (user: ReturnType<typeof userEvent.setup>, name: string) => {
      await user.click(await screen.findByRole('menuitemradio', { name }));
    };

    it('uncoloured it reads Colour ▾ in grey, right after Category', async () => {
      await theForm(anItem({ colour: null }));

      const chip = await colourChip('Colour');
      expect(chip).toHaveTextContent('Colour▾');
      expect(chip).toHaveClass('text-ink-faint');
      const line = within(screen.getByRole('group', { name: 'Fields' })).getAllByRole('button');
      expect(line.indexOf(chip)).toBe(line.indexOf(await categoryChipButton()) + 1);
    });

    it('coloured it shows a dot of the colour and ▾', async () => {
      await theForm(anItem({ colour: 'green' }));

      const chip = await colourChip('Colour: Green');
      expect(chip).toHaveTextContent('▾');
      expect(chip.querySelector('span[style*="--color-cat-green"]')).not.toBeNull();
    });

    it('in the modal, holds the colour until Save', async () => {
      const user = await theForm(anItem());

      await user.click(await colourChip('Colour'));
      await swatch(user, 'Rose');
      expect(await colourChip('Colour: Rose')).toBeVisible();
      expect(held.send).not.toHaveBeenCalled();
      await user.click(screen.getByRole('button', { name: 'Save' }));

      await waitFor(() => expect(held.close).toHaveBeenCalledTimes(1));
      expect(sent()).toEqual([expect.objectContaining({ name: 'set_item_colour', payload: expect.objectContaining({ itemId: 'item-1', colour: 'rose' }) })]);
    });

    it('in the modal, Cancel after a pick writes nothing', async () => {
      const user = await theForm(anItem());

      await user.click(await colourChip('Colour'));
      await swatch(user, 'Rose');
      await user.click(screen.getByRole('button', { name: 'Cancel' }));

      await waitFor(() => expect(held.close).toHaveBeenCalled());
      expect(held.send).not.toHaveBeenCalled();
    });

    it('docked, sends the colour at once', async () => {
      held.itemFormPresentation = 'docked';
      const user = await theForm(anItem());

      await user.click(await colourChip('Colour'));
      await swatch(user, 'Sky');

      await waitFor(() => expect(sent()).toEqual([expect.objectContaining({ name: 'set_item_colour', payload: expect.objectContaining({ colour: 'sky' }) })]));
    });

    it('None sends none', async () => {
      const user = await theForm(anItem({ colour: 'green' }));

      await user.click(await colourChip('Colour: Green'));
      await swatch(user, 'None');
      await user.click(screen.getByRole('button', { name: 'Save' }));

      await waitFor(() => expect(held.close).toHaveBeenCalledTimes(1));
      expect(sent()).toEqual([expect.objectContaining({ name: 'set_item_colour', payload: expect.objectContaining({ colour: null }) })]);
    });

    it('on a phone, sits behind More…, right after Due date, and is sent on Save', async () => {
      await atWidth(390, async () => {
        const user = await thePhonePage(anItem());

        expect(screen.queryByRole('button', { name: 'Colour' })).toBeNull();
        await user.click(screen.getByRole('button', { name: 'More…' }));
        const chip = await colourChip('Colour');
        const chips = within(screen.getByRole('group', { name: 'Fields' })).getAllByRole('button');
        expect(chips.indexOf(chip)).toBe(chips.findIndex((one) => one.textContent === 'Due date') + 1);
        await user.click(chip);
        await swatch(user, 'Teal');
        expect(held.send).not.toHaveBeenCalled();
        await user.click(screen.getByRole('button', { name: 'Save' }));

        await screen.findByRole('button', { name: 'Close' });
        expect(sent()).toEqual([expect.objectContaining({ name: 'set_item_colour', payload: expect.objectContaining({ colour: 'teal' }) })]);
      });
    });
  });

  /**
   * "Repeating Items: the Repeats box shows a due date you can’t set there…" (issue 2287; first made by
   * "Recurring items…", issue 2234): the ↻ Repeats chip beside Due. What day a rule gives is
   * packages/shared/tests/unit/domain/repeat-rule.test.ts's; what is asked here is what the chip and its box say, which
   * date controls go once the Item repeats, and what is sent and when.
   */
  describe('the Repeats chip beside Due asks how often, then the day, and sends the whole schedule, at once docked and on Save otherwise', () => {
    // Far enough on that today never moves the days the box says, which are written as the screen writes them, in the device's own region.
    const MONDAY = '2090-01-09';
    const says = (day: string) => weekdayDayYearLabel(day);
    const repeating = (over: Partial<Item> = {}) =>
      anItem({ dueDate: MONDAY, repeatFrequency: 'weekly', repeatAnchorOn: MONDAY, repeatTimeZone: 'UTC', ...over });
    const chip = (name: RegExp) => screen.findByRole('button', { name });
    const howOften = async () => screen.findByRole('combobox', { name: 'How often' });
    const choose = async (user: ReturnType<typeof userEvent.setup>, name: string) => {
      await user.selectOptions(await howOften(), name);
    };
    const sentence = () => document.querySelector('[data-radix-popper-content-wrapper] p')?.textContent ?? '';
    const quickDays = () => within(screen.getByRole('group', { name: 'Fields' })).queryByRole('group', { name: 'Due' });

    it('on an Item that does not repeat the Due line is unchanged and ↻ Repeats follows it, opening on weekly on the due date\'s weekday', async () => {
      const user = await theForm(anItem({ dueDate: MONDAY }));

      const open = await chip(/Repeats/);
      expect(open).toHaveTextContent('↻ Repeats');
      expect(quickDays()).not.toBeNull();
      const line = within(screen.getByRole('group', { name: 'Fields' })).getAllByRole('button');
      expect(line.indexOf(open)).toBeGreaterThan(line.findIndex((one) => /Today/.test(one.textContent ?? '')));
      await user.click(open);

      expect(await howOften()).toHaveValue('weekly');
      expect(screen.getByRole('radio', { name: 'Mon' })).toBeChecked();
      expect(sentence()).toBe(`This one is due ${says(MONDAY)}, the next ${says('2090-01-16')}.`);
      expect(screen.getByRole('button', { name: 'Repeat' })).toBeVisible();
      expect(screen.queryByRole('button', { name: 'Stop repeating' })).toBeNull();
    });

    it('on an Item with no due date the box opens on weekly and works its date out from today', async () => {
      const user = await theForm(anItem({ dueDate: null }));

      await user.click(await chip(/Repeats/));

      expect(await howOften()).toHaveValue('weekly');
      expect(sentence()).toMatch(/^This one is due .*, the next /);
    });

    it.each([
      { situation: 'daily', frequency: 'Daily', controls: [] as string[], absent: ['radiogroup:On', 'combobox:Day of the month', 'combobox:Month of the quarter', 'combobox:Month'] },
      { situation: 'weekly', frequency: 'Weekly', controls: ['radiogroup:On'], absent: ['combobox:Day of the month', 'combobox:Month of the quarter', 'combobox:Month'] },
      { situation: 'monthly', frequency: 'Monthly', controls: ['combobox:Day of the month'], absent: ['radiogroup:On', 'combobox:Month of the quarter', 'combobox:Month'] },
      { situation: 'quarterly', frequency: 'Quarterly', controls: ['combobox:Day of the month', 'combobox:Month of the quarter'], absent: ['radiogroup:On', 'combobox:Month'] },
      { situation: 'yearly', frequency: 'Yearly', controls: ['combobox:Day of the month', 'combobox:Month'], absent: ['radiogroup:On', 'combobox:Month of the quarter'] },
    ])('$situation shows its own day controls', async ({ frequency, controls, absent }) => {
      const user = await theForm(anItem({ dueDate: MONDAY }));
      await user.click(await chip(/Repeats/));

      await choose(user, frequency);

      const find = (spec: string) => screen.queryByRole(spec.split(':')[0] as 'combobox' | 'radiogroup', { name: spec.split(':')[1]! });
      for (const spec of controls) expect(find(spec), spec).not.toBeNull();
      for (const spec of absent) expect(find(spec), spec).toBeNull();
    });

    it('the days of the month are the 1st to the 30th and the last day', async () => {
      const user = await theForm(anItem({ dueDate: MONDAY }));
      await user.click(await chip(/Repeats/));
      await choose(user, 'Monthly');

      const days = within(screen.getByRole('combobox', { name: 'Day of the month' })).getAllByRole('option').map((one) => one.textContent);

      expect(days).toHaveLength(31);
      expect([days[0], days[28], days[29], days[30]]).toEqual(['the 1st', 'the 29th', 'the 30th', 'the last day']);
    });

    it('a choice changed moves the sentence, with the year on a date outside this year', async () => {
      const user = await theForm(anItem({ dueDate: MONDAY }));
      await user.click(await chip(/Repeats/));

      await choose(user, 'Quarterly');
      await user.selectOptions(screen.getByRole('combobox', { name: 'Day of the month' }), 'the last day');
      await user.selectOptions(screen.getByRole('combobox', { name: 'Month of the quarter' }), 'the 3rd month (Mar, Jun, Sep, Dec)');

      expect(sentence()).toBe(`This one is due ${says('2090-03-31')}, the next ${says('2090-06-30')}.`);
    });

    it('Escape on a box opened from ↻ Repeats leaves the Item as it was', async () => {
      held.itemFormPresentation = 'docked';
      const user = await theForm(anItem({ dueDate: MONDAY }));
      await user.click(await chip(/Repeats/));
      await choose(user, 'Monthly');

      await user.keyboard('{Escape}');

      expect(await chip(/Repeats/)).toHaveTextContent('↻ Repeats');
      expect(held.send).not.toHaveBeenCalled();
    });

    it('once the Item repeats the chip reads the schedule and its date, and Today, Tmrw, +7d and the date picker are gone', async () => {
      await theForm(repeating());

      const open = await chip(/Every Mon/);
      expect(open).toHaveTextContent(`↻ Every Mon · ${dueDateLabel(MONDAY)}`);
      expect(quickDays()).toBeNull();
      for (const gone of ['Today', 'Tmrw', '+7d']) expect(screen.queryByRole('button', { name: gone })).toBeNull();
      expect(screen.queryByRole('button', { name: /Pick a due date|Due /u })).toBeNull();
    });

    it('on an Item that repeats the box opens on its rule and offers Save and Stop repeating', async () => {
      const user = await theForm(repeating());

      await user.click(await chip(/Every Mon/));

      expect(await howOften()).toHaveValue('weekly');
      expect(screen.getByRole('radio', { name: 'Mon' })).toBeChecked();
      expect(within((await howOften()).parentElement!).getByRole('button', { name: 'Save' })).toBeVisible();
      expect(screen.getByRole('button', { name: 'Stop repeating' })).toBeVisible();
      expect(screen.queryByRole('button', { name: 'Repeat' })).toBeNull();
    });

    it('a schedule counting from the 30th opens on the 30th', async () => {
      const user = await theForm(repeating({ repeatFrequency: 'monthly', repeatAnchorOn: '2089-11-30', dueDate: '2090-01-30' }));

      await user.click(await chip(/Monthly/));

      expect(await howOften()).toHaveValue('monthly');
      expect(screen.getByRole('combobox', { name: 'Day of the month' })).toHaveValue('30');
    });

    it('in the modal, holds the choice until Save, and Cancel writes nothing', async () => {
      const user = await theForm(anItem({ dueDate: MONDAY }));

      await user.click(await chip(/Repeats/));
      await choose(user, 'Monthly');
      await user.click(screen.getByRole('button', { name: 'Repeat' }));
      expect(await chip(/Monthly/)).toBeVisible();
      expect(held.send).not.toHaveBeenCalled();
      await user.click(screen.getByRole('button', { name: 'Cancel' }));

      await waitFor(() => expect(held.close).toHaveBeenCalled());
      expect(held.send).not.toHaveBeenCalled();
    });

    it('in the modal, Save sends one change with how often, the day it counts from and the due date, in the device’s time zone', async () => {
      const user = await theForm(anItem({ dueDate: MONDAY }));

      await user.click(await chip(/Repeats/));
      await choose(user, 'Quarterly');
      await user.selectOptions(screen.getByRole('combobox', { name: 'Day of the month' }), 'the last day');
      await user.selectOptions(screen.getByRole('combobox', { name: 'Month of the quarter' }), 'the 3rd month (Mar, Jun, Sep, Dec)');
      await user.click(screen.getByRole('button', { name: 'Repeat' }));
      await user.click(screen.getByRole('button', { name: 'Save' }));

      await waitFor(() => expect(held.close).toHaveBeenCalledTimes(1));
      expect(sent()).toEqual([
        expect.objectContaining({
          name: 'set_repeat',
          payload: expect.objectContaining({
            itemId: 'item-1',
            repeat: { frequency: 'quarterly', timeZone: expect.any(String), anchorOn: '2090-03-31', dueDate: '2090-03-31' },
          }),
        }),
      ]);
    });

    it('docked, Repeat sends the schedule at once, as one change', async () => {
      held.itemFormPresentation = 'docked';
      const user = await theForm(anItem({ dueDate: MONDAY }));

      await user.click(await chip(/Repeats/));
      await user.click(screen.getByRole('button', { name: 'Repeat' }));

      await waitFor(() =>
        expect(sent()).toEqual([
          expect.objectContaining({
            name: 'set_repeat',
            payload: expect.objectContaining({ repeat: expect.objectContaining({ frequency: 'weekly', anchorOn: MONDAY, dueDate: MONDAY }) }),
          }),
        ]),
      );
    });

    it('docked, Save on a schedule moved to another day sends the new day and date in one change', async () => {
      held.itemFormPresentation = 'docked';
      const user = await theForm(repeating());

      await user.click(await chip(/Every Mon/));
      await user.click(screen.getByRole('radio', { name: 'Fri' }));
      await user.click(screen.getByRole('button', { name: 'Save' }));

      await waitFor(() =>
        expect(sent()).toEqual([
          expect.objectContaining({
            name: 'set_repeat',
            payload: expect.objectContaining({ repeat: expect.objectContaining({ frequency: 'weekly', anchorOn: '2090-01-13', dueDate: '2090-01-13' }) }),
          }),
        ]),
      );
    });

    it('docked, Save with nothing changed sends nothing', async () => {
      held.itemFormPresentation = 'docked';
      const user = await theForm(repeating());

      await user.click(await chip(/Every Mon/));
      await user.click(screen.getByRole('button', { name: 'Save' }));

      expect(held.send).not.toHaveBeenCalled();
    });

    it('docked, Undo of Repeat stops the schedule and puts the due date it moved back', async () => {
      held.itemFormPresentation = 'docked';
      const user = await theForm(anItem({ dueDate: MONDAY }), [], true);
      await user.click(await chip(/Repeats/));
      await choose(user, 'Quarterly');
      await user.selectOptions(screen.getByRole('combobox', { name: 'Day of the month' }), 'the last day');
      await user.selectOptions(screen.getByRole('combobox', { name: 'Month of the quarter' }), 'the 3rd month (Mar, Jun, Sep, Dec)');
      await user.click(screen.getByRole('button', { name: 'Repeat' }));
      await waitFor(() => expect(sent().map((change) => change.name)).toEqual(['set_repeat']));
      expect(await chip(/Quarterly/)).toHaveTextContent(dueDateLabel('2090-03-31')!);

      await user.click(await screen.findByText('Undo'));

      await waitFor(() => expect(sent().map((change) => change.name)).toEqual(['set_repeat', 'set_repeat', 'set_due_date']));
      expect(sent()[1]).toMatchObject({ payload: { repeat: null } });
      expect(sent()[2]).toMatchObject({ payload: { dueDate: MONDAY } });
      expect(await screen.findByRole('button', { name: `Due ${dueDateLabel(MONDAY)}` })).toBeVisible();
      expect(await chip(/Repeats/)).toHaveTextContent('↻ Repeats');
    });

    it('an overdue Item whose rule is left as it was says its own date, and Save with nothing changed sends nothing', async () => {
      held.itemFormPresentation = 'docked';
      // A Tuesday long past, so today is always after it.
      const OVERDUE = '2020-01-07';
      const user = await theForm(repeating({ dueDate: OVERDUE, repeatAnchorOn: OVERDUE }));

      const open = await chip(/Every Tue/);
      expect(open).toHaveTextContent(dueDateLabel(OVERDUE)!);
      await user.click(open);
      expect(sentence()).toMatch(new RegExp(`^This one is due ${weekdayDayYearLabel(OVERDUE)},`));
      await user.click(screen.getByRole('button', { name: 'Save' }));

      expect(held.send).not.toHaveBeenCalled();
    });

    it('a schedule whose counting day no longer fits the due date opens on the weekday the chip names', async () => {
      // A wait for a reply moved the due date (a Monday) and left the day the schedule counts from (a Thursday after it).
      const user = await theForm(repeating({ dueDate: MONDAY, repeatAnchorOn: '2090-01-19' }));

      await user.click(await chip(/Every Mon/));

      expect(screen.getByRole('radio', { name: 'Mon' })).toBeChecked();
      expect(screen.getByRole('radio', { name: 'Thu' })).not.toBeChecked();
      expect(sentence()).toMatch(new RegExp(`^This one is due ${weekdayDayYearLabel(MONDAY)},`));
    });

    it('docked, Stop repeating stops it at once and keeps the date, and the Due line comes back', async () => {
      held.itemFormPresentation = 'docked';
      const user = await theForm(repeating());

      await user.click(await chip(/Every Mon/));
      await user.click(screen.getByRole('button', { name: 'Stop repeating' }));

      await waitFor(() => expect(sent()).toEqual([expect.objectContaining({ name: 'set_repeat', payload: expect.objectContaining({ itemId: 'item-1', repeat: null }) })]));
      expect(await chip(/Repeats/)).toBeVisible();
      expect(quickDays()).not.toBeNull();
      expect(screen.getByRole('button', { name: `Due ${dueDateLabel(MONDAY)}` })).toBeVisible();
    });

    it('on a phone, sits behind More…, after Colour, takes the Due chip\'s place once it repeats, and is sent on Save', async () => {
      await atWidth(390, async () => {
        const user = await thePhonePage(anItem({ dueDate: MONDAY }));

        await user.click(screen.getByRole('button', { name: 'More…' }));
        const open = await chip(/Repeats/);
        const chips = within(screen.getByRole('group', { name: 'Fields' })).getAllByRole('button');
        expect(chips.indexOf(open)).toBe(chips.findIndex((one) => /Colour/.test(one.textContent ?? '')) + 1);
        await user.click(open);
        await choose(user, 'Quarterly');
        await user.click(screen.getByRole('button', { name: 'Repeat' }));
        expect(held.send).not.toHaveBeenCalled();
        expect(within(screen.getByRole('group', { name: 'Fields' })).queryByRole('button', { name: /^Due/ })).toBeNull();
        await user.click(screen.getByRole('button', { name: 'Save' }));

        await screen.findByRole('button', { name: 'Close' });
        expect(sent()).toEqual([expect.objectContaining({ name: 'set_repeat', payload: expect.objectContaining({ repeat: expect.objectContaining({ frequency: 'quarterly' }) }) })]);
      });
    });
  });
});

/**
 * "Show what Cockpit changed on the item itself, and name it for what it is"
 * (issue 690): the last tab on an item's form, and a note under the tabs. What
 * decides the note from the history and what has been seen is
 * tests/unit/cockpitChanges.test.ts; what is asked here is what the form draws
 * and when it reads.
 */
describe('Suggestions', () => {
  let nextAttempt = 0;

  /** An attempt that changed nothing, unless told otherwise. */
  function anAttempt(over: Partial<RewriteHistoryEntry> = {}): RewriteHistoryEntry {
    nextAttempt += 1;
    return {
      id: `attempt-${nextAttempt}`,
      itemId: 'item-1',
      titleBefore: 'call ann re q3 numbers',
      titleAfter: null,
      descriptionBefore: 'call ann re q3 numbers',
      descriptionAfter: null,
      proposedPanelName: null,
      status: 'rewritten',
      message: null,
      attemptedAt: '2026-10-01T09:00:00.000Z',
      looksAt: 'texts-and-panel',
      suggestedPanelBefore: null,
      suggestedPanelAfter: null,
      prioritySet: null,
      dueDateSet: null,
      workspaceSet: null,
      panelsFiledOn: [],
      ...over,
    };
  }

  const titleChange = (over: Partial<RewriteHistoryEntry> = {}) =>
    anAttempt({ titleAfter: 'Call Ann about the Q3 numbers', ...over });
  const bothChanged = (over: Partial<RewriteHistoryEntry> = {}) =>
    anAttempt({ titleAfter: 'Call Ann', descriptionAfter: 'Call Ann about the Q3 numbers.', ...over });

  const changesTab = () => screen.getByRole('tab', { name: 'Suggestions' });
  const note = () => screen.queryByText(/^Cockpit changed the /);
  /** The note arrives behind the form, so it is waited for. */
  const theNote = () => screen.findByText(/^Cockpit changed the /);
  const seeWhatChanged = () => screen.getByRole('button', { name: 'See suggestions' });
  /** The History's read has settled once the note, or its absence, can be told from "not yet". */
  const theHistoryHasBeenRead = () => new Promise((resolve) => setTimeout(resolve, 20));

  describe('an item’s form always has a Suggestions tab, listing exactly the times Cockpit changed something, newest first', () => {
    afterEach(() => {
      vi.restoreAllMocks();
    });

    it.each([
      { situation: 'Cockpit never touched the item', history: [] },
      { situation: 'Cockpit looked and left it as it was', history: [anAttempt({ status: 'left-as-is', message: 'nothing to act on' })] },
      { situation: 'an attempt still working', history: [anAttempt({ status: 'pending' })] },
      { situation: 'an attempt that failed', history: [anAttempt({ status: 'failed', message: '429 rate_limit_error' })] },
      { situation: 'a rewrite that came back identical', history: [anAttempt({ titleAfter: 'call ann re q3 numbers' })] },
    ])('says Cockpit has not changed anything where $situation', async ({ history }) => {
      held.history = history;
      const user = await theForm();

      await user.click(changesTab());

      expect(await screen.findByText('Cockpit has not changed anything on this item.')).toBeVisible();
      expect(screen.queryByRole('button', { name: /Changed|Failed|Working|Nothing/ })).toBeNull();
    });

    it('opens with a sentence saying what the tab holds', async () => {
      const user = await theForm();

      await user.click(changesTab());

      expect(
        await screen.findByText(
          'What Cockpit set or changed on this Item from what your note said, field by field, with what each was before.',
        ),
      ).toBeVisible();
    });

    it('lists one change as a row saying what changed, why and when', async () => {
      deviceIsIn('Europe/Brussels');
      deviceSpeaks('nl-BE');
      const change = titleChange({ looksAt: 'texts-and-panel', attemptedAt: '2026-10-01T09:00:00.000Z' });
      held.history = [change];
      const user = await theForm();

      await user.click(changesTab());

      const row = await screen.findByRole('button', { name: /Changed the title/ });
      expect(row).toHaveTextContent('When you captured it');
      expect(row).toHaveTextContent('1 Oct 2026, 11:00');
    });

    it('lists two changes, the newer first, each saying why', async () => {
      held.history = [
        titleChange({ looksAt: 'texts-and-panel', attemptedAt: '2026-10-01T09:00:00.000Z' }),
        anAttempt({
          looksAt: 'panel',
          suggestedPanelAfter: { id: 'p-1', name: 'Compliance', dashboardName: 'Day to day' },
          attemptedAt: '2026-10-02T09:00:00.000Z',
        }),
      ];
      const user = await theForm();

      await user.click(changesTab());

      const rows = await screen.findAllByRole('button', { name: /^Changed the / });
      expect(rows.map((row) => row.textContent)).toEqual([
        expect.stringContaining('Changed the suggested panel'),
        expect.stringContaining('Changed the title'),
      ]);
      expect(rows[0]).toHaveTextContent('After you filed another item');
      expect(rows[1]).toHaveTextContent('When you captured it');
    });

    it('opens a row to what the title was and what it became', async () => {
      held.history = [titleChange()];
      const user = await theForm();
      await user.click(changesTab());

      await user.click(await screen.findByRole('button', { name: /Changed the title/ }));

      expect(screen.getByRole('deletion')).toHaveTextContent('call ann re q3 numbers');
      expect(screen.getByRole('insertion')).toHaveTextContent('Call Ann about the Q3 numbers');
    });
  });

  describe('the note under the tabs says Cockpit changed the title or description until the person has seen or edited it', () => {
    it.each([
      { situation: 'the title only', history: () => [titleChange()], says: 'Cockpit changed the title' },
      {
        situation: 'the description only',
        history: () => [anAttempt({ descriptionAfter: 'Call Ann about the Q3 numbers.' })],
        says: 'Cockpit changed the description',
      },
      { situation: 'both', history: () => [bothChanged()], says: 'Cockpit changed the title and description' },
    ])('names $situation', async ({ history, says }) => {
      held.history = history();
      await theForm();

      expect(await theNote()).toHaveTextContent(`${says} · See suggestions`);
    });

    it.each([
      { situation: 'only the suggested panel', history: () => [anAttempt({ looksAt: 'panel', suggestedPanelAfter: { id: 'p-1', name: 'Compliance', dashboardName: 'Day to day' } })] },
      { situation: 'nothing', history: () => [] as RewriteHistoryEntry[] },
    ])('is not there for $situation', async ({ history }) => {
      held.history = history();
      const user = await theForm();
      await theHistoryHasBeenRead();

      expect(note()).toBeNull();
      // A change to the suggested panel is still in the tab.
      await user.click(changesTab());
      if (history().length > 0) expect(await screen.findByRole('button', { name: /suggested panel/ })).toBeVisible();
    });

    it('opens the Suggestions tab from See suggestions', async () => {
      held.history = [titleChange()];
      const user = await theForm();
      await theNote();

      await user.click(seeWhatChanged());

      expect(changesTab()).toHaveAttribute('aria-selected', 'true');
      expect(await screen.findByRole('button', { name: /Changed the title/ })).toBeVisible();
    });

    it('is gone once the tab has been opened by its own button, and stays gone when the form is opened again', async () => {
      held.history = [titleChange()];
      const user = await theForm();
      await theNote();

      await user.click(changesTab());
      await user.click(screen.getByRole('tab', { name: 'Item' }));
      expect(note()).toBeNull();

      cleanup();
      await theForm();
      await theHistoryHasBeenRead();

      expect(note()).toBeNull();
    });

    it.each([
      {
        situation: 'a different title is saved',
        change: bothChanged,
        edit: async (user: ReturnType<typeof userEvent.setup>) => user.type(titleBox(), ' now'),
        goes: true,
      },
      {
        situation: 'only the description is saved, where both were changed',
        change: bothChanged,
        edit: async (user: ReturnType<typeof userEvent.setup>) => user.type(descriptionBox(), 'Notes'),
        goes: true,
      },
      {
        situation: 'a different priority is saved',
        change: titleChange,
        edit: async (user: ReturnType<typeof userEvent.setup>) => user.click(priorityFlag('High')),
        goes: false,
      },
    ])('after $situation', async ({ change, edit, goes }) => {
      held.history = [change()];
      const user = await theForm();
      await theNote();
      await edit(user);

      await user.click(screen.getByRole('button', { name: 'Save' }));

      await waitFor(() => expect(held.close).toHaveBeenCalledTimes(1));
      if (goes) await waitFor(() => expect(note()).toBeNull());
      else expect(note()).not.toBeNull();
    });

    it('is gone for a docked form once a field is finished, as it is for Save', async () => {
      held.itemFormPresentation = 'docked';
      held.history = [titleChange()];
      const user = await theForm();
      await theNote();

      await user.type(titleBox(), ' now');
      await user.tab();

      await waitFor(() => expect(note()).toBeNull());
    });

    it('returns, for the new change, when Cockpit changes it again after the first was seen', async () => {
      held.history = [titleChange({ attemptedAt: '2026-10-01T09:00:00.000Z' })];
      const user = await theForm();
      await theNote();
      await user.click(changesTab());
      await user.click(screen.getByRole('tab', { name: 'Item' }));
      expect(note()).toBeNull();
      cleanup();

      held.history = [
        anAttempt({ descriptionAfter: 'Call Ann.', attemptedAt: '2026-10-02T09:00:00.000Z' }),
        ...held.history,
      ];
      await theForm();

      expect(await theNote()).toHaveTextContent('Cockpit changed the description');
    });
  });

  describe('the form opens at once, and its suggestions arrive behind it', () => {
    it('draws the form and its tab with no note while the history is slow, then adds the note', async () => {
      held.history = [titleChange()];
      let arrive: () => void = () => {};
      held.historyGate = new Promise<void>((resolve) => {
        arrive = resolve;
      });

      await theForm();

      expect(titleBox()).toBeVisible();
      expect(changesTab()).toBeVisible();
      expect(note()).toBeNull();

      await act(async () => arrive());

      expect(await theNote()).toBeVisible();
    });

    it('says the history could not be read in the tab, with a retry, while the rest of the form works', async () => {
      held.history = [titleChange()];
      held.historyFails = true;
      const user = await theForm();
      await user.click(changesTab());

      expect(await screen.findByRole('alert')).toHaveTextContent('Cockpit is having trouble');
      expect(note()).toBeNull();
      await user.click(screen.getByRole('tab', { name: 'Item' }));
      await user.type(titleBox(), ' now');
      expect(titleBox()).toHaveValue('Part 11 now');

      held.historyFails = false;
      await user.click(changesTab());
      await user.click(screen.getByRole('button', { name: 'Try again' }));

      expect(await screen.findByRole('button', { name: /Changed the title/ })).toBeVisible();
    });

    it('says in the tab that a history saved by an older version can’t be loaded offline, while the rest of the form works', async () => {
      await saveRead({
        queryKey: ['rewriteHistory', 'item', 'item-1'],
        data: { entries: [aHistoryEntrySavedBeforePanelsFiledOn()] },
        savedAt: Date.now(),
      });
      await restoreSavedReads(new QueryClient());
      held.historyFails = true;
      try {
        const user = await theForm();
        stand({ found: true, connecting: false });
        await user.click(changesTab());

        expect(
          await screen.findByText("Suggestions were saved by an older version and can't be loaded offline."),
        ).toBeVisible();
        await user.click(screen.getByRole('tab', { name: 'Item' }));
        await user.type(titleBox(), ' now');
        expect(titleBox()).toHaveValue('Part 11 now');
      } finally {
        resetStanding();
        await forgetEverySavedRead();
      }
    });

    it('says a history never opened here can’t be loaded offline, rather than looking for it for good', async () => {
      held.historyFails = true;
      try {
        const user = await theForm();
        stand({ found: true, connecting: false });
        await user.click(changesTab());

        expect(await screen.findByText("Suggestions can't be loaded offline.")).toBeVisible();
      } finally {
        resetStanding();
      }
    });
  });

  describe('the tab and the note follow the item as it changes', () => {
    it('shows the note and lists the new row when a rewrite lands while the form is open', async () => {
      held.items = [anItem({ title: 'call ann re q3 numbers' })];
      const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
      const shell = () => (
        <QueryClientProvider client={client}>
          <ItemForm />
        </QueryClientProvider>
      );
      const { rerender } = render(shell());
      await screen.findByLabelText('Title');
      await theHistoryHasBeenRead();
      expect(note()).toBeNull();

      // The rewrite settles: the history gains a row and the item its new
      // title, which reaches the open form as a changed snapshot.
      held.history = [titleChange()];
      held.items = [
        anItem({ title: 'Call Ann about the Q3 numbers', updatedAt: '2026-10-01T09:00:01.000Z' }),
      ];
      rerender(shell());

      expect(await theNote()).toHaveTextContent('Cockpit changed the title');
      await userEvent.setup().click(changesTab());
      expect(await screen.findByRole('button', { name: /Changed the title/ })).toBeVisible();
    });
  });
});

/**
 * F1: where the form's Copy link sits and when it is drawn ("Copy an Item's
 * link from its menu and its form", issue 1247). The address and the titled
 * link are tests/unit/itemLink.test.ts's, and the link opening the Item in a
 * fresh page is tests/e2e/copy-item-link.test.ts's.
 */
describe('Item editing', () => {
  const FALCON = {
    id: 'p-falcon',
    tenantId: 't',
    dashboardId: 'd1',
    name: 'Falcon',
    kind: 'items',
    neverPropose: false,
    filter: null,
    sort: null,
  } as Panel;
  const onAPanel = () => {
    held.dashboards = [{ id: 'd1', name: 'Work' }];
    held.panels = [FALCON];
    held.filings = [{ panelId: 'p-falcon', itemId: 'item-1', position: 0 }];
  };
  const copyLink = () => screen.queryByRole('button', { name: 'Copy link' });
  async function atPhoneWidth<T>(width: number, run: () => Promise<T>): Promise<T> {
    const original = window.innerWidth;
    Object.defineProperty(window, 'innerWidth', { configurable: true, value: width });
    try {
      return await run();
    } finally {
      Object.defineProperty(window, 'innerWidth', { configurable: true, value: original });
    }
  }

  /** Opens the form the way the situation draws it: a desk's window or docked form, or a phone's page read or being edited. */
  const opened = {
    'a window': { width: 1280, presentation: 'centered', open: () => theForm() },
    'a docked form': { width: 1280, presentation: 'docked', open: () => theForm() },
    'a phone’s page': { width: 390, presentation: 'centered', open: () => thePhonePage() },
  } as const;

  describe('the form offers Copy link beside Dock or Center, or under ⋯ on a phone, and not while the Item is in the Inbox', () => {
    it.each([
      { situation: 'a window', beside: 'Dock' },
      { situation: 'a docked form', beside: 'Center' },
    ] as const)('$situation: directly left of $beside', async ({ situation, beside }) => {
      const { width, presentation, open } = opened[situation];
      await atPhoneWidth(width, async () => {
        onAPanel();
        held.itemFormPresentation = presentation;
        await open();

        const link = await screen.findByRole('button', { name: 'Copy link' });

        expect(link.nextElementSibling).toBe(screen.getByRole('button', { name: beside }));
      });
    });

    it('a phone’s page: under ⋯, with the tabs', async () => {
      await atPhoneWidth(390, async () => {
        onAPanel();
        const user = await thePhonePage();

        await user.click(await screen.findByRole('button', { name: 'More' }));

        expect(entriesOf(await screen.findByRole('menu'))).toEqual(['Attachments', 'Details', 'Relations', 'Suggestions', 'Copy link']);
      });
    });

    it.each([{ situation: 'a window' }, { situation: 'a phone’s page' }] as const)(
      '$situation: none for an Item in the Inbox',
      async ({ situation }) => {
        const { width, open } = opened[situation];
        await atPhoneWidth(width, async () => {
          await open();

          expect(copyLink()).toBeNull();
        });
      },
    );
  });

  /**
   * "Wrap a Dashboard row's Panels instead of squeezing them" (issue 1414): the
   * docked form's Close joins the buttons at its top, where the row at its foot
   * held nothing else. That Close still closes it is tests/e2e/item-editing.test.ts's.
   */
  describe('the docked form’s top row is Copy link, Center, Close, with nothing at its foot, and the centered form keeps Cancel and Save there', () => {
    const buttonsBeside = (name: 'Dock' | 'Center') =>
      within(screen.getByRole('button', { name }).parentElement!)
        .getAllByRole('button')
        .map((button) => button.textContent);

    it.each([
      { situation: 'docked, an Item on a Panel', onAPanel: true, beside: 'Center', top: ['Copy link', 'Center', 'Close'] },
      { situation: 'docked, an Item in the Inbox', onAPanel: false, beside: 'Center', top: ['Center', 'Close'] },
    ] as const)('$situation: $top at the top', async ({ onAPanel: filed, beside, top }) => {
      if (filed) onAPanel();
      held.itemFormPresentation = 'docked';
      await theForm();

      expect(buttonsBeside(beside)).toEqual(top);
      // The only Close there is, and no foot to hold another or a Save.
      expect(screen.getAllByRole('button', { name: 'Close' })).toHaveLength(1);
      expect(screen.queryByRole('button', { name: 'Cancel' })).toBeNull();
      expect(screen.queryByRole('button', { name: 'Save' })).toBeNull();
    });

    it('centered: Copy link and Dock at the top, Cancel and Save at the foot, and no Close', async () => {
      onAPanel();
      held.itemFormPresentation = 'centered';
      await theForm();

      expect(buttonsBeside('Dock')).toEqual(['Copy link', 'Dock']);
      expect(
        within(screen.getByRole('button', { name: 'Save' }).parentElement!)
          .getAllByRole('button')
          .map((button) => button.textContent),
      ).toEqual(['Cancel', 'Save']);
      expect(screen.queryByRole('button', { name: 'Close' })).toBeNull();
    });
  });

  /**
   * "Move Split… and Email… onto the fields line of an Item's form" (issue
   * 1935): at a desk the line ends … Wait for reply… · Write… · + Attach · Split…,
   * and a phone's page while editing has the same four among its chips. What a
   * press does is the draft's and the window's own tests'; one press of each is
   * kept here so a miswired handler fails.
   */
  describe('Write…, Reply… and Split… are among the fields’ buttons, in the order Wait for reply…, Write…, + Attach, Split…', () => {
    const GMAIL: Mailbox = { sourceAccountId: 'sa-gmail', connectorId: 'gmail', name: 'anna@example.com' };
    const followed = (): Conversation => ({
      itemId: 'item-1',
      source: 'gmail',
      conversationId: 't-1',
      link: 'https://mail.google.com/mail/?authuser=anna%40example.com#all/t-1',
      lastBy: 'them',
      lastFrom: 'Steven Noels',
      lastAt: '2026-11-20T09:00:00.000Z',
      lastExcerpt: 'Thursday?',
      messageCount: 2,
      startedAt: '2026-11-04T09:00:00.000Z',
      withWhom: 'steven@noels.be',
    });
    const NAMES = ['Wait for reply…', 'Write…', 'Reply…', '+ Attach', 'Split…'];
    /** The buttons of the fields line or chips row that are about mail, attaching or splitting, in the order drawn. */
    const onTheLine = async () => {
      await screen.findByRole('group', { name: 'Fields' });
      await openMore(userEvent.setup());
      const fields = within(await screen.findByRole('group', { name: 'Fields' }));
      // Fetched behind the form: the line is complete once Split… has arrived.
      await fields.findByRole('button', { name: 'Split…' });
      return fields
        .getAllByRole('button')
        .map((button) => button.textContent!)
        .filter((text) => NAMES.includes(text));
    };
    const aMailbox = () => {
      held.mailboxes = [GMAIL];
    };

    it.each([
      { situation: 'docked', presentation: 'docked' as const },
      { situation: 'centered', presentation: 'centered' as const },
    ])('$situation at a desk, with nothing under the description', async ({ presentation }) => {
      aMailbox();
      held.itemFormPresentation = presentation;
      await theForm();
      await screen.findByRole('button', { name: 'Write…' });

      expect(await onTheLine()).toEqual(['Wait for reply…', 'Write…', '+ Attach', 'Split…']);
      const attach = screen.getByRole('button', { name: '+ Attach' });
      for (const name of ['Write…', 'Split…']) {
        expect(screen.getByRole('button', { name })).toHaveClass(...attach.className.split(' ').filter(Boolean));
      }
    });

    it('puts Write… and Reply… on the line for an Item that follows a conversation, and none by the conversation', async () => {
      aMailbox();
      held.conversations = [followed()];
      await theForm();
      await screen.findByRole('button', { name: 'Reply…' });

      expect(await onTheLine()).toEqual(['Wait for reply…', 'Write…', 'Reply…', '+ Attach', 'Split…']);
      const section = within(screen.getByRole('region', { name: 'Conversation' }));
      expect(section.getByRole('link', { name: 'Open the latest email in Gmail' })).toBeVisible();
      expect(section.queryByRole('button', { name: /Reply|Email/ })).toBeNull();
    });

    /** The parts are fetched behind the form: an absence is only a finding once they have arrived and drawn what they would. */
    /**
     * The parts are fetched behind the form: an absence is only a finding once
     * they have arrived and drawn what they would. The chunks are awaited
     * themselves (never a sleep), then a control or section that one of them
     * draws is waited for, since a lazy part draws a render after its chunk.
     */
    const theFetchedPartsHaveSettled = async (signal: 'Split…' | 'the Conversation section') => {
      await Promise.all([
        import('../../../src/components/ItemFormEmail'),
        import('../../../src/components/ItemFormSplit'),
        import('../../../src/components/ItemFormConversation'),
      ]);
      if (signal === 'Split…') await screen.findByRole('button', { name: 'Split…' });
      else await screen.findByRole('region', { name: 'Conversation' });
    };

    it('offers neither Write… nor Split… for an Item finished with', async () => {
      aMailbox();
      held.conversations = [followed()];
      await theForm(anItem({ completedAt: '2026-11-01T10:00:00.000Z' }));

      // The Conversation section is drawn by the chunk that once held Reply…, so its arrival is the signal.
      await theFetchedPartsHaveSettled('the Conversation section');
      expect(screen.getByRole('button', { name: '+ Attach' })).toBeVisible();
      expect(screen.queryByRole('button', { name: 'Write…' })).toBeNull();
      expect(screen.queryByRole('button', { name: 'Reply…' })).toBeNull();
      expect(screen.queryByRole('button', { name: 'Split…' })).toBeNull();
    });

    it('offers no Write… where no mailbox can make a draft, and Split… all the same', async () => {
      held.mailboxes = [];
      await theForm();

      await theFetchedPartsHaveSettled('Split…');
      expect(await onTheLine()).toEqual(['Wait for reply…', '+ Attach', 'Split…']);
    });

    it('takes neither Write… nor Split… while a save is in flight, as + Attach is taken', async () => {
      aMailbox();
      held.itemFormPresentation = 'centered';
      const user = await theForm();
      await screen.findByRole('button', { name: 'Write…' });
      await screen.findByRole('button', { name: 'Split…' });
      let letItLand: (() => void) | undefined;
      held.send.mockImplementation(
        () =>
          new Promise((settle) => {
            letItLand = () => settle({ ok: true as const, applied: true });
          }),
      );

      await user.type(screen.getByLabelText('Title'), ' more');
      await user.click(screen.getByRole('button', { name: 'Save' }));

      await waitFor(() => expect(screen.getByRole('button', { name: '+ Attach' })).toBeDisabled());
      expect(screen.getByRole('button', { name: 'Write…' })).toBeDisabled();
      expect(screen.getByRole('button', { name: 'Split…' })).toBeDisabled();
      letItLand?.();
      await waitFor(() => expect(held.close).toHaveBeenCalledTimes(1));
    });

    it('is not in the form’s header, so the header’s buttons are the ones they were', async () => {
      onAPanel();
      await theForm();

      const header = screen.getByRole('button', { name: 'Dock' }).parentElement!;
      expect(within(header).queryByRole('button', { name: 'Split…' })).toBeNull();
      expect(await screen.findByRole('button', { name: 'Split…' })).toBeInTheDocument();
    });

    it('opens the Split window for the Item, naming it', async () => {
      const user = await theForm(anItem({ description: 'One idea.\n\nAnother idea.' }));

      await user.click(await screen.findByRole('button', { name: 'Split…' }));

      expect(await screen.findByRole('heading', { name: /^Split “/ })).toBeInTheDocument();
    });

    it('waits for what is typed and not written, which is not what the window would read', async () => {
      held.itemFormPresentation = 'centered';
      const user = await theForm(anItem({ description: 'One idea.\n\nAnother idea.' }));
      expect(await screen.findByRole('button', { name: 'Split…' })).toBeEnabled();
      expect(screen.getByRole('button', { name: 'Split…' })).not.toHaveAttribute('title');

      await user.type(screen.getByLabelText('Title'), ' and more');

      expect(screen.getByRole('button', { name: 'Split…' })).toBeDisabled();
      expect(screen.getByRole('button', { name: 'Split…' })).toHaveAttribute('title', 'Save your changes first');
    });

    it.each([
      { situation: 'one paragraph', description: 'Pay the rent before Friday.', enabled: false },
      { situation: 'no description at all', description: null, enabled: false },
      { situation: 'one list of three lines', description: '- Pay the rent\n- Book the ferry\n- Ask Sam', enabled: true },
    ])('greys out Split… on the fields line and says why only where there is nothing to cut between: $situation', async ({ description, enabled }) => {
      held.itemFormPresentation = 'centered';
      await theForm(anItem({ description }));

      const button = await screen.findByRole('button', { name: 'Split…' });

      if (enabled) {
        expect(button).toBeEnabled();
        expect(button).not.toHaveAttribute('title');
      } else {
        expect(button).toBeDisabled();
        expect(button).toHaveAttribute('title', 'Nothing to split: it holds one paragraph');
      }
    });

    it('offers Split… for one paragraph and one file, as there are two blocks to cut between', async () => {
      held.itemFormPresentation = 'centered';
      held.attachments = [{ id: 'f1', itemId: 'item-1', filename: 'quote.pdf', contentType: 'application/pdf' }] as never;
      await theForm(anItem({ description: 'Pay the rent before Friday.' }));

      expect(await screen.findByRole('button', { name: 'Split…' })).toBeEnabled();
    });

    it('closes the form once the Item is split, as the form holds the words from before', async () => {
      const user = await theForm(anItem({ description: 'One idea.\n\nAnother idea.' }));
      await user.click(await screen.findByRole('button', { name: 'Split…' }));
      await screen.findByRole('heading', { name: /^Split “/ });
      // The window opens on the note uncut: a cut between the two paragraphs is what makes something to split off.
      await user.click(await screen.findByRole('button', { name: /cut here/ }));

      await user.click(screen.getByRole('button', { name: 'Split off 1 Item' }));

      expect(held.close).toHaveBeenCalled();
    });

    describe('Write… asks for a draft and the conversation says Draft started', () => {
      const answers: ((link: string) => void)[] = [];
      beforeEach(() => {
        vi.spyOn(window, 'open').mockReturnValue({ location: { href: '' }, opener: {}, close: vi.fn() } as unknown as Window);
        vi.mocked(makeADraft).mockReset();
        vi.mocked(makeADraft).mockReturnValue(new Promise<string>((resolve) => answers.push(resolve)));
      });
      afterEach(async () => {
        for (const answer of answers.splice(0)) answer('https://mail.google.com/mail/#drafts');
        await new Promise((resolve) => setTimeout(resolve, 0));
        vi.restoreAllMocks();
        localStorage.clear();
      });

      it('from the line', async () => {
        aMailbox();
        const user = await theForm();

        await user.click(await screen.findByRole('button', { name: 'Write…' }));

        await waitFor(() => expect(makeADraft).toHaveBeenCalledWith('ws-work', 'item-1', expect.objectContaining({ sourceAccountId: 'sa-gmail' })));
        expect(await screen.findByText(/Draft started/)).toBeInTheDocument();
        // The conversation says so in the button's place; a second press would be dropped.
        expect(screen.queryByRole('button', { name: 'Write…' })).toBeNull();
        expect(screen.queryByRole('button', { name: 'Email in a new child…' })).toBeNull();
      });
    });

    it('offers one Split… and one Reply… where a phone page’s chips could not load, and takes them while a save is in flight', async () => {
      aMailbox();
      held.conversations = [followed()];
      chipsGoneWrong.now = true;
      vi.spyOn(console, 'error').mockImplementation(() => {});
      try {
        await atPhoneWidth(390, async () => {
          const user = await thePhonePage();
          expect(await screen.findByText('The fields could not load. Reload Cockpit to try again.')).toBeVisible();

          const section = within(await screen.findByRole('region', { name: 'Conversation' }));
          expect(await section.findByRole('button', { name: 'Reply…' })).toBeEnabled();
          expect(screen.getAllByRole('button', { name: 'Split…' })).toHaveLength(1);
          expect(screen.getAllByRole('button', { name: /^Reply…$/ })).toHaveLength(1);

          let letItLand: (() => void) | undefined;
          held.send.mockImplementation(
            () =>
              new Promise((settle) => {
                letItLand = () => settle({ ok: true as const, applied: true });
              }),
          );
          await user.type(screen.getByLabelText('Title'), ' more');
          await user.click(screen.getByRole('button', { name: 'Save' }));

          await waitFor(() => expect(screen.getByRole('button', { name: 'Split…' })).toBeDisabled());
          expect(section.getByRole('button', { name: 'Reply…' })).toBeDisabled();
          letItLand?.();
        });
      } finally {
        chipsGoneWrong.now = false;
        vi.mocked(console.error).mockRestore();
      }
    });

    describe('on a phone’s page', () => {
      it('while editing, the same buttons are chips after Wait for reply…, each as tall as + Attach', async () => {
        aMailbox();
        await atPhoneWidth(390, async () => {
          await thePhonePage();

          expect(await onTheLine()).toEqual(['Wait for reply…', 'Write…', '+ Attach', 'Split…']);
          const attach = screen.getByRole('button', { name: '+ Attach' });
          expect(attach).toHaveClass('h-9');
          for (const name of ['Write…', 'Split…']) {
            expect(screen.getByRole('button', { name })).toHaveClass(...attach.className.split(' ').filter(Boolean));
          }
        });
      });

      it('while editing, an Item that follows a conversation has Write… and Reply… among the chips and none in the conversation', async () => {
        aMailbox();
        held.conversations = [followed()];
        await atPhoneWidth(390, async () => {
          await thePhonePage();

          expect(await onTheLine()).toEqual(['Wait for reply…', 'Write…', 'Reply…', '+ Attach', 'Split…']);
          expect(within(screen.getByRole('region', { name: 'Conversation' })).queryByRole('button', { name: /Reply/ })).toBeNull();
        });
      });
    });
  });

  /**
   * "Item form: a description can't be rewritten once words were added at its end…" (issue 2160): *Rewrite* beside *Split…*, asked
   * of the Worker, which writes the description in the background. What it asks, how the button reads and what the tab that asked
   * is told are the form's; what the Worker writes is apps/api/tests/integration/http/rewrite-a-description.test.ts.
   */
  describe('Rewrite sits beside Split…, reads Rewriting… while a rewrite is under way, and says how it ended in the tab that asked', () => {
    const WORDS = 'Skyscrapers partnership.\n\n## How to tell my story\n\nOpen with the 1962 shipyard photo.';
    const REWRITTEN = 'Skyscrapers partnership: open with the 1962 shipyard photo.';
    const sentAsks = () => (held.send.mock.calls as unknown as [{ name: string; payload: { attemptId: string } }][]).map(([change]) => change).filter((change) => change.name === 'ask_for_a_rewrite');
    const aRewriteRow = (over: Partial<RewriteHistoryEntry>): RewriteHistoryEntry => ({
      id: 'attempt-1',
      itemId: 'item-1',
      titleBefore: 'Skyscrapers partnership',
      titleAfter: null,
      descriptionBefore: WORDS,
      descriptionAfter: null,
      proposedPanelName: null,
      status: 'pending',
      message: null,
      attemptedAt: new Date().toISOString(),
      looksAt: 'rewrite',
      suggestedPanelBefore: null,
      suggestedPanelAfter: null,
      prioritySet: null,
      dueDateSet: null,
      workspaceSet: null,
      panelsFiledOn: [],
      ...over,
    });
    const rewriteButton = () => screen.findByRole('button', { name: /^Rewrit(e|ing…)$/ });
    /** The ask is answered as the Worker answers it. */
    const asking = (answer: Record<string, unknown> = { ok: true as const, applied: true }) => held.send.mockImplementation((async () => answer) as never);
    /** The history read again, as the form does on the answer to the ask and while a rewrite is under way. */
    const theHistoryIsReadAgain = () =>
      act(async () => {
        await theClient.invalidateQueries({ queryKey: ['rewriteHistory', 'item', 'item-1'] });
      });
    const setWidth = (width: number) => Object.defineProperty(window, 'innerWidth', { configurable: true, value: width });
    afterEach(() => setWidth(1024));

    it('is on the fields line at a desk, after Split…', async () => {
      held.itemFormPresentation = 'centered';
      await theForm(anItem({ description: WORDS }));

      const fields = within(await screen.findByRole('group', { name: 'Fields' }));
      await fields.findByRole('button', { name: 'Rewrite' });

      const names = fields.getAllByRole('button').map((button) => button.textContent);
      expect(names.slice(names.indexOf('Split…'))).toEqual(['Split…', 'Rewrite']);
      expect(screen.getByRole('button', { name: 'Rewrite' })).toHaveClass(...screen.getByRole('button', { name: 'Split…' }).className.split(' ').filter(Boolean));
    });

    it('is among the chips of a phone’s page while editing, after Split…', async () => {
      setWidth(390);
      await thePhonePage(anItem({ description: WORDS }));

      await userEvent.click(await screen.findByRole('button', { name: 'More…' }));
      const chips = within(await screen.findByRole('group', { name: 'Fields' }));
      await chips.findByRole('button', { name: 'Rewrite' });

      const names = chips.getAllByRole('button').map((button) => button.textContent);
      expect(names.slice(names.indexOf('Split…'))).toEqual(['Split…', 'Rewrite']);
    });

    it('is not on the form of a finished Item, as Split… is not', async () => {
      await theForm(anItem({ description: WORDS, completedAt: '2026-11-01T10:00:00.000Z' }));
      await Promise.all([import('../../../src/components/ItemFormSplit'), import('../../../src/components/ItemFormEmail')]);

      expect(screen.queryByRole('button', { name: /^Rewrit/ })).toBeNull();
      expect(screen.queryByRole('button', { name: 'Split…' })).toBeNull();
    });

    it('is on, with what it does for its tip, where the description can be rewritten', async () => {
      await theForm(anItem({ description: WORDS }));

      const button = await rewriteButton();

      expect(button).toBeEnabled();
      expect(button).toHaveAttribute('title', 'Let Claude rewrite the description, keeping everything it says');
    });

    it('is off, saying Save your changes first, while what is typed is not written', async () => {
      const user = await theForm(anItem({ description: WORDS }));
      await rewriteButton();

      await user.type(screen.getByLabelText('Title'), ' and more');

      expect(screen.getByRole('button', { name: 'Rewrite' })).toBeDisabled();
      expect(screen.getByRole('button', { name: 'Rewrite' })).toHaveAttribute('title', 'Save your changes first');
    });

    it.each([
      { situation: 'no description', description: null, title: 'There is no description to rewrite' },
      { situation: 'a description of spaces', description: '  \n ', title: 'There is no description to rewrite' },
      { situation: 'a description over 20,000 characters', description: 'a'.repeat(20_001), title: 'The description is over 20,000 characters, more than Claude can rewrite in one go' },
    ])('is off, with the reason, for $situation', async ({ description, title }) => {
      await theForm(anItem({ description }));

      const button = await rewriteButton();

      expect(button).toBeDisabled();
      expect(button).toHaveAttribute('title', title);
    });

    it('is on for exactly 20,000 characters', async () => {
      await theForm(anItem({ description: 'a'.repeat(20_000) }));

      expect(await rewriteButton()).toBeEnabled();
    });

    it('asks the Worker for the Item’s rewrite at the press and reads Rewriting…, off, from then', async () => {
      asking();
      const user = await theForm(anItem({ description: WORDS }));

      await user.click(await rewriteButton());

      const [ask] = sentAsks();
      expect(ask).toMatchObject({ name: 'ask_for_a_rewrite', payload: { itemId: 'item-1', workspaceId: 'ws-work', attemptId: expect.any(String) } });
      const reading = await screen.findByRole('button', { name: 'Rewriting…' });
      expect(reading).toBeDisabled();
      expect(sentAsks()).toHaveLength(1);
    });

    it('reads Rewriting…, off, in a form opened after the ask, from the row the ask left', async () => {
      held.history = [aRewriteRow({})];

      await theForm(anItem({ description: WORDS }));

      expect(await screen.findByRole('button', { name: 'Rewriting…' })).toBeDisabled();
    });

    it('does not read a row that has gone unsettled for ever as a rewrite under way', async () => {
      held.history = [aRewriteRow({ attemptedAt: new Date(Date.now() - 11 * 60 * 1000).toISOString() })];

      await theForm(anItem({ description: WORDS }));

      expect(await rewriteButton()).toHaveTextContent('Rewrite');
      expect(screen.getByRole('button', { name: 'Rewrite' })).toBeEnabled();
    });

    it('shows the new text in the editor and offers Undo in the tab that asked, when it lands', async () => {
      asking();
      const user = await theForm(anItem({ description: WORDS }), [], true);
      await user.click(await rewriteButton());
      const [ask] = sentAsks();
      await screen.findByRole('button', { name: 'Rewriting…' });

      held.history = [aRewriteRow({ id: ask!.payload.attemptId, status: 'rewritten', descriptionAfter: REWRITTEN })];
      await theHistoryIsReadAgain();

      await waitFor(() => expect(descriptionBox()).toHaveValue(REWRITTEN));
      expect(await screen.findByText('The description was rewritten')).toBeVisible();
      expect(await screen.findByRole('button', { name: 'Rewrite' })).toBeEnabled();
    });

    it('puts the old description back, as an ordinary edit, on Undo', async () => {
      asking();
      const user = await theForm(anItem({ description: WORDS }), [], true);
      await user.click(await rewriteButton());
      const [ask] = sentAsks();
      held.history = [aRewriteRow({ id: ask!.payload.attemptId, status: 'rewritten', descriptionAfter: REWRITTEN })];
      await theHistoryIsReadAgain();
      await screen.findByText('The description was rewritten');
      held.send.mockClear();

      fireEvent.click(screen.getByText('Undo'));

      await waitFor(() => expect(held.send).toHaveBeenCalledWith(expect.objectContaining({ name: 'set_description', payload: expect.objectContaining({ itemId: 'item-1', description: WORDS }) })));
      await waitFor(() => expect(descriptionBox()).toHaveValue(WORDS));
    });

    it('leaves what was typed since in the box, and offers the Undo all the same, where it lands', async () => {
      asking();
      const user = await theForm(anItem({ description: WORDS }), [], true);
      await user.click(await rewriteButton());
      const [ask] = sentAsks();
      await user.type(descriptionBox(), ' And this.');

      held.history = [aRewriteRow({ id: ask!.payload.attemptId, status: 'rewritten', descriptionAfter: REWRITTEN })];
      await theHistoryIsReadAgain();

      expect(await screen.findByText('The description was rewritten')).toBeVisible();
      expect(descriptionBox()).toHaveValue(`${WORDS} And this.`);
    });

    it('puts the old description back on Undo without taking what was typed after it landed out of the box', async () => {
      asking();
      const user = await theForm(anItem({ description: WORDS }), [], true);
      await user.click(await rewriteButton());
      const [ask] = sentAsks();
      held.history = [aRewriteRow({ id: ask!.payload.attemptId, status: 'rewritten', descriptionAfter: REWRITTEN })];
      await theHistoryIsReadAgain();
      await screen.findByText('The description was rewritten');
      await waitFor(() => expect(descriptionBox()).toHaveValue(REWRITTEN));
      await user.type(descriptionBox(), ' And this.');
      held.send.mockClear();

      fireEvent.click(screen.getByText('Undo'));

      await waitFor(() => expect(held.send).toHaveBeenCalledWith(expect.objectContaining({ name: 'set_description', payload: expect.objectContaining({ itemId: 'item-1', description: WORDS }) })));
      expect(descriptionBox()).toHaveValue(`${REWRITTEN} And this.`);
    });

    it('reads Rewrite again in the tab that asked where its row is still pending once its time is up', async () => {
      asking();
      const user = await theForm(anItem({ description: WORDS }), [], true);
      await user.click(await rewriteButton());
      const [ask] = sentAsks();
      await screen.findByRole('button', { name: 'Rewriting…' });

      held.history = [aRewriteRow({ id: ask!.payload.attemptId, attemptedAt: new Date(Date.now() - 11 * 60 * 1000).toISOString() })];
      await theHistoryIsReadAgain();

      expect(await screen.findByRole('button', { name: 'Rewrite' })).toBeEnabled();
    });

    it('draws no bar where it lands in a form that was closed and opened again, and the note under the tabs says Cockpit changed the description', async () => {
      held.history = [aRewriteRow({ status: 'rewritten', descriptionAfter: REWRITTEN })];

      await theForm(anItem({ description: REWRITTEN }), [], true);

      expect(await screen.findByText(/^Cockpit changed the description/)).toBeVisible();
      expect(screen.queryByText('The description was rewritten')).toBeNull();
      expect(screen.queryByText('Undo')).toBeNull();
    });

    it('shows a rewrite that lands while the form is open and was not asked here, without a bar', async () => {
      held.history = [aRewriteRow({})];
      await theForm(anItem({ description: WORDS }), [], true);
      await screen.findByRole('button', { name: 'Rewriting…' });

      held.history = [aRewriteRow({ status: 'rewritten', descriptionAfter: REWRITTEN })];
      await theHistoryIsReadAgain();

      await waitFor(() => expect(descriptionBox()).toHaveValue(REWRITTEN));
      expect(screen.queryByText('The description was rewritten')).toBeNull();
      expect(await screen.findByRole('button', { name: 'Rewrite' })).toBeEnabled();
    });

    it('says why in the bar, in the tab that asked, where the rewrite settles as not rewritten', async () => {
      asking();
      const user = await theForm(anItem({ description: WORDS }), [], true);
      await user.click(await rewriteButton());
      const [ask] = sentAsks();

      held.history = [aRewriteRow({ id: ask!.payload.attemptId, status: 'left-as-is', message: 'not rewritten: you changed the description since it was asked for' })];
      await theHistoryIsReadAgain();

      expect(await screen.findByText('The description was not rewritten: you changed the description since it was asked for')).toBeVisible();
      expect(descriptionBox()).toHaveValue(WORDS);
      expect(await screen.findByRole('button', { name: 'Rewrite' })).toBeEnabled();
    });

    it('says why in the bar where the Worker refuses the ask, and reads Rewrite again', async () => {
      asking({ ok: true as const, applied: false, notRewritten: 'the description is over 20,000 characters, more than Claude can rewrite in one go' });
      const user = await theForm(anItem({ description: WORDS }), [], true);

      await user.click(await rewriteButton());

      expect(await screen.findByText(/^The description was not rewritten: the description is over 20,000 characters/)).toBeVisible();
      expect(await screen.findByRole('button', { name: 'Rewrite' })).toBeEnabled();
    });

    it('says why in the bar where the ask itself fails, and reads Rewrite again', async () => {
      held.send.mockImplementation((async () => {
        throw new CommandRefused(0, 'You are working offline');
      }) as never);
      const user = await theForm(anItem({ description: WORDS }), [], true);

      await user.click(await rewriteButton());

      expect(await screen.findByText('The description was not rewritten: You are working offline')).toBeVisible();
      expect(await screen.findByRole('button', { name: 'Rewrite' })).toBeEnabled();
    });
  });

  /**
   * "Item form: opened just after Claude rewrote the description…" (issue 2341): a form opened from a copy of the Workspace taken before a
   * rewrite, whose first read of what Cockpit changed already says it was rewritten, never saw the rewrite under way. The order of
   * the two reads is the whole bug, which a browser cannot be made to produce on demand.
   */
  describe('An open form shows the description as Cockpit last rewrote it, unless you typed over it', () => {
    const WORDS = 'Skyscrapers partnership.\n\n## How to tell my story\n\nOpen with the 1962 shipyard photo.';
    const REWRITTEN = 'Skyscrapers partnership: open with the 1962 shipyard photo.';
    const THE_REWRITE: RewriteHistoryEntry = {
      id: 'attempt-1',
      itemId: 'item-1',
      titleBefore: 'Skyscrapers partnership',
      titleAfter: null,
      descriptionBefore: WORDS,
      descriptionAfter: REWRITTEN,
      proposedPanelName: null,
      status: 'rewritten',
      message: null,
      attemptedAt: '2026-10-01T09:00:00.000Z',
      looksAt: 'rewrite',
      suggestedPanelBefore: null,
      suggestedPanelAfter: null,
      prioritySet: null,
      dueDateSet: null,
      workspaceSet: null,
      panelsFiledOn: [],
    };
    /** The form with a way to hand it the Workspace again, as the live updates do. */
    async function openForm(item: Item) {
      held.items = [item];
      const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
      theClient = client;
      const shell = () => (
        <QueryClientProvider client={client}>
          <UndoWhatJustHappened>
            <ItemForm />
          </UndoWhatJustHappened>
        </QueryClientProvider>
      );
      const { rerender } = render(shell());
      await screen.findByLabelText('Title');
      await theEditorHasArrived();
      return {
        user: userEvent.setup(),
        theItemNowSays: (words: string) => {
          held.items = [anItem({ description: words, updatedAt: '2026-10-01T09:00:01.000Z' })];
          rerender(shell());
        },
      };
    }
    const theHistoryArrives = async (release: () => void) => {
      await act(async () => {
        release();
        await theClient.invalidateQueries({ queryKey: ['rewriteHistory', 'item', 'item-1'] });
      });
    };
    const heldHistory = () => {
      let release = () => {};
      held.historyGate = new Promise<void>((resolve) => {
        release = resolve;
      });
      return release;
    };

    it('shows the rewritten words, with no bar, where the rewrite landed before the first read of the history', async () => {
      const release = heldHistory();
      held.history = [THE_REWRITE];
      const { theItemNowSays } = await openForm(anItem({ description: WORDS }));
      expect(descriptionBox()).toHaveValue(WORDS);

      theItemNowSays(REWRITTEN);
      await theHistoryArrives(release);

      await waitFor(() => expect(descriptionBox()).toHaveValue(REWRITTEN));
      expect(screen.queryByText('The description was rewritten')).toBeNull();
    });

    it('shows the words Claude gave a captured note, once they arrive', async () => {
      held.history = [{ ...THE_REWRITE, looksAt: 'texts-and-panel' }];
      const { theItemNowSays } = await openForm(anItem({ description: WORDS }));

      theItemNowSays(REWRITTEN);

      await waitFor(() => expect(descriptionBox()).toHaveValue(REWRITTEN));
    });

    it('shows what you typed, where you typed before the history was read', async () => {
      const release = heldHistory();
      held.history = [THE_REWRITE];
      const { user, theItemNowSays } = await openForm(anItem({ description: WORDS }));
      await user.type(descriptionBox(), ' And this.');

      theItemNowSays(REWRITTEN);
      await theHistoryArrives(release);

      await new Promise((resolve) => setTimeout(resolve, 50));
      expect(descriptionBox()).toHaveValue(`${WORDS} And this.`);
    });

    it('shows the old words, where what you typed was typed back to them before the history was read', async () => {
      const release = heldHistory();
      held.history = [THE_REWRITE];
      const { user, theItemNowSays } = await openForm(anItem({ description: WORDS }));
      await user.type(descriptionBox(), 'x');
      await user.type(descriptionBox(), '{Backspace}');
      expect(descriptionBox()).toHaveValue(WORDS);

      theItemNowSays(REWRITTEN);
      await theHistoryArrives(release);

      await new Promise((resolve) => setTimeout(resolve, 50));
      expect(descriptionBox()).toHaveValue(WORDS);
    });

    it('keeps a reading you chose, where it says the words the rewrite replaced', async () => {
      held.itemFormPresentation = 'docked';
      held.history = [THE_REWRITE];
      const readings = [{ title: 'As it was said', description: WORDS, meaning: 'the note, untouched' }];
      const { user } = await openForm(anItem({ description: REWRITTEN, readings }));
      await waitFor(() => expect(descriptionBox()).toHaveValue(REWRITTEN));

      await user.click(screen.getByRole('button', { name: /As it was said/ }));

      await new Promise((resolve) => setTimeout(resolve, 50));
      expect(descriptionBox()).toHaveValue(WORDS);
    });

    it('shows the rewritten words on a phone, where what you typed was cancelled before they arrived', async () => {
      await atWidth(390, async () => {
        held.history = [THE_REWRITE];
        const { user, theItemNowSays } = await openForm(anItem({ description: WORDS }));
        await user.type(descriptionBox(), ' And this.');
        await user.click(screen.getByRole('button', { name: 'Cancel' }));
        await waitFor(() => expect(descriptionBox()).toHaveValue(WORDS));

        theItemNowSays(REWRITTEN);

        await waitFor(() => expect(descriptionBox()).toHaveValue(REWRITTEN));
      });
    });

    it('shows the rewritten words once they arrive, where the history said rewritten first', async () => {
      held.history = [THE_REWRITE];
      const { theItemNowSays } = await openForm(anItem({ description: WORDS }));
      await new Promise((resolve) => setTimeout(resolve, 50));
      expect(descriptionBox()).toHaveValue(WORDS);

      theItemNowSays(REWRITTEN);

      await waitFor(() => expect(descriptionBox()).toHaveValue(REWRITTEN));
      expect(screen.queryByText('The description was rewritten')).toBeNull();
    });

    it('shows the words put back, where the rewrite was put back before the form was opened', async () => {
      held.history = [THE_REWRITE];
      await openForm(anItem({ description: WORDS }));

      await new Promise((resolve) => setTimeout(resolve, 50));
      expect(descriptionBox()).toHaveValue(WORDS);
    });

    it('shows the edited words, where an older rewrite has had the description edited by hand since', async () => {
      held.history = [THE_REWRITE];
      await openForm(anItem({ description: `${REWRITTEN} And this.` }));

      await new Promise((resolve) => setTimeout(resolve, 50));
      expect(descriptionBox()).toHaveValue(`${REWRITTEN} And this.`);
    });
  });

  /**
   * "Item form: the Undo of a rewrite is gone after 10 seconds: add Put back to its row on the Suggestions tab" (issue 2162):
   * which rows offer it is `putBackOffer` (tests/unit/cockpitChanges.test.ts); what pressing it sends and says is here.
   */
  describe('Put back on a rewrite’s row writes the description from before as an ordinary edit, with its own Undo', () => {
    const WORDS = 'Skyscrapers partnership.\n\n## How to tell my story\n\nOpen with the 1962 shipyard photo.';
    const REWRITTEN = 'Skyscrapers partnership: open with the 1962 shipyard photo.';
    const aLandedRewrite = (): RewriteHistoryEntry => ({
      id: 'attempt-1',
      itemId: 'item-1',
      titleBefore: 'Skyscrapers partnership',
      titleAfter: null,
      descriptionBefore: WORDS,
      descriptionAfter: REWRITTEN,
      proposedPanelName: null,
      status: 'rewritten',
      message: null,
      attemptedAt: '2026-10-01T09:00:00.000Z',
      looksAt: 'rewrite',
      suggestedPanelBefore: null,
      suggestedPanelAfter: null,
      prioritySet: null,
      dueDateSet: null,
      workspaceSet: null,
      panelsFiledOn: [],
    });
    const changesTab = () => screen.getByRole('tab', { name: 'Suggestions' });
    const setDescriptions = () =>
      (held.send.mock.calls as unknown as [{ name: string; payload: { description: string } }][])
        .map(([change]) => change)
        .filter((change) => change.name === 'set_description')
        .map((change) => change.payload.description);

    it('shows the old description in the editor and offers Undo, which writes the rewrite again', async () => {
      held.history = [aLandedRewrite()];
      const user = await theForm(anItem({ description: REWRITTEN }), [], true);
      await user.click(changesTab());

      await user.click(await screen.findByRole('button', { name: 'Put back' }));

      expect(await screen.findByText('The description was put back')).toBeVisible();
      await waitFor(() => expect(descriptionBox()).toHaveValue(WORDS));
      expect(setDescriptions()).toEqual([WORDS]);

      fireEvent.click(screen.getByText('Undo'));

      await waitFor(() => expect(setDescriptions()).toEqual([WORDS, REWRITTEN]));
    });

    it('is not offered once the description is no longer the rewrite', async () => {
      held.history = [aLandedRewrite()];
      const user = await theForm(anItem({ description: `${REWRITTEN} And this.` }), [], true);
      await user.click(changesTab());

      expect(await screen.findByRole('button', { name: /Changed the description/ })).toBeVisible();
      expect(screen.queryByRole('button', { name: 'Put back' })).toBeNull();
    });

    it('says the Item changed elsewhere where the edit is answered as stale, and sends nothing more', async () => {
      held.history = [aLandedRewrite()];
      const user = await theForm(anItem({ description: REWRITTEN }), [], true);
      await user.click(changesTab());
      held.send.mockImplementation(() => Promise.resolve({ ok: true as const, applied: false }));

      await user.click(await screen.findByRole('button', { name: 'Put back' }));

      expect(await screen.findByText(/^The description was not put back/)).toBeVisible();
      expect(screen.queryByText('The description was put back')).toBeNull();
      expect(descriptionBox()).toHaveValue(REWRITTEN);
    });

    it('is on the row of a phone’s page, under the before and after, as it is at a desk', async () => {
      const wasWide = window.innerWidth;
      Object.defineProperty(window, 'innerWidth', { configurable: true, value: 390 });
      try {
        held.history = [aLandedRewrite()];
        const user = await thePhonePage(anItem({ description: REWRITTEN }), [], true);
        await user.click(await screen.findByRole('button', { name: 'More' }));
        await user.click(await screen.findByRole('menuitem', { name: 'Suggestions' }));
        await user.click(await screen.findByRole('button', { name: /Changed the description/ }));

        const put = await screen.findByRole('button', { name: 'Put back' });
        const lines = screen.getByRole('list', { name: '' }).querySelector('dl');
        expect(lines).not.toBeNull();
        expect(lines!.compareDocumentPosition(put) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
      } finally {
        Object.defineProperty(window, 'innerWidth', { configurable: true, value: wasWide });
      }
    });

    it('writes once for two presses made before the first has landed', async () => {
      held.history = [aLandedRewrite()];
      const user = await theForm(anItem({ description: REWRITTEN }), [], true);
      await user.click(changesTab());
      let land: (answer: { ok: true; applied: true }) => void = () => {};
      held.send.mockImplementation(() => new Promise((resolve) => (land = resolve)));

      const button = await screen.findByRole('button', { name: 'Put back' });
      fireEvent.click(button);
      fireEvent.click(button);
      land({ ok: true, applied: true });

      expect(await screen.findByText('The description was put back')).toBeVisible();
      expect(setDescriptions()).toEqual([WORDS]);
    });
  });

  describe('Copy link from the form copies the Item’s workspace address, and the bar says whether it did', () => {
    afterEach(() => {
      vi.unstubAllGlobals();
    });

    it.each([
      { situation: 'a window', width: 1280, open: (item: Item) => theForm(item, [], true) },
      { situation: 'a phone’s page', width: 390, open: (item: Item) => thePhonePage(item, [], true) },
    ])('$situation: the plain address and a link titled with the Item, "Link copied" and no Undo', async ({ width, open }) => {
      await atPhoneWidth(width, async () => {
        onAPanel();
        const user = await open(anItem({ title: 'Part <11>' }));
        // After the form, whose user-event setup puts a clipboard of its own in place.
        const { written } = aClipboard();

        // A phone's page keeps it in the menu under ⋯, with the tabs.
        if (width < 768) {
          await user.click(await screen.findByRole('button', { name: 'More' }));
          await user.click(await screen.findByRole('menuitem', { name: 'Copy link' }));
        } else await user.click(await screen.findByRole('button', { name: 'Copy link' }));

        const link = `${window.location.origin}/w/ws-work?item=item-1`;
        // The bar first: it is shown once the write has landed, which is what `written` waits on.
        expect(await screen.findByText('Link copied')).toBeInTheDocument();
        expect(written).toEqual([{ 'text/plain': link, 'text/html': `<a href="${link}">Part &lt;11&gt;</a>` }]);
        expect(screen.queryByRole('button', { name: 'Undo' })).toBeNull();
      });
    });

    it('says it could not where the browser refuses, and sends nothing', async () => {
      onAPanel();
      const user = await theForm(anItem(), [], true);
      aClipboard({ refuses: true });

      await user.click(await screen.findByRole('button', { name: 'Copy link' }));

      expect(await screen.findByText("Couldn't copy the link")).toBeInTheDocument();
      expect(held.send).not.toHaveBeenCalled();
      expect(held.close).not.toHaveBeenCalled();
    });
  });
});

describe('Item editing', () => {
  /**
   * The POC's Relations tab ("Brainstorming: an Item can't hold other Items",
   * issue 1825). Which rows the snapshot carries is proved against a real store
   * (apps/api/tests/integration/http/item-children.test.ts).
   */
  describe('Relations lists the Items holding this one and the Items it holds, and each opens', () => {
    const PEOPLE = anItem({ id: 'item-people', title: 'People' });
    const MENTOR = anItem({ id: 'item-mentor', title: 'Mentor' });

    beforeEach(() => {
      held.children = [
        { parentId: PEOPLE.id, childId: 'item-1', position: 0 },
        { parentId: 'item-1', childId: MENTOR.id, position: 0 },
      ];
      held.open = vi.fn();
    });

    it('is titled with how many, and lists Parents and Children', async () => {
      const user = await theForm(anItem({ childrenCount: 2, childrenDone: 0 }), [PEOPLE, MENTOR]);

      await user.click(screen.getByRole('tab', { name: 'Relations · 3' }));

      // Fetched when the tab opens, so it is waited for.
      const relations = await screen.findByRole('region', { name: 'Relations' });
      expect(within(relations).getByRole('heading', { name: 'Parents' }).nextElementSibling).toHaveTextContent('People');
      expect(within(relations).getByRole('heading', { name: 'Children' }).nextElementSibling).toHaveTextContent('Mentor');
      expect(within(relations).getByText('1 more, finished earlier')).toBeVisible();
    });

    it.each([
      { situation: 'a parent', name: 'People', id: 'item-people' },
      { situation: 'a child', name: 'Mentor', id: 'item-mentor' },
    ])('opens $situation', async ({ name, id }) => {
      const user = await theForm(anItem({ childrenCount: 1, childrenDone: 0 }), [PEOPLE, MENTOR]);
      await user.click(screen.getByRole('tab', { name: /^Relations/ }));

      await user.click(within(await screen.findByRole('region', { name: 'Relations' })).getByRole('button', { name }));

      expect(held.open).toHaveBeenCalledWith(id);
    });

    it('says there are none, with no count, for an Item in nothing and holding nothing', async () => {
      held.children = [];
      const user = await theForm();

      await user.click(screen.getByRole('tab', { name: 'Relations' }));

      expect(await screen.findByText('No parents, children, links or whiteboards yet.')).toBeVisible();
    });
  });

  /**
   * *On whiteboards* ("Brainstorming: give every Dashboard a whiteboard of its own", issue 1829), each card on a whiteboard
   * Panel named by the Panel (issue 1918); which cards the read carries is the API's.
   */
  describe('Relations names each whiteboard the Item is on, and the box it is in, and goes to the card', () => {
    const board = (id: string, dashboardId: string, name = 'Plan'): Panel => ({ ...aPanelNamed(id, name), dashboardId, kind: 'whiteboard' }) as Panel;
    const card = (id: string, panelId: string, boxId: string | null) => ({ id, panelId, itemId: 'item-1', boxId, x: 0, y: 0 });
    const box = { id: 'box-people', panelId: 'wb-novel', parentBoxId: null, label: 'People', colour: null, x: 0, y: 0, w: 300, h: 200, collapsed: false };

    it.each([
      { situation: 'a card on open space', cards: [card('card-1', 'wb-plan', null)], reads: ['Ideas'] },
      { situation: 'a card in a box', cards: [card('card-1', 'wb-novel', 'box-people')], reads: ['Plan · in People'] },
      { situation: 'a card in a box and one on another whiteboard of the same Dashboard', cards: [card('card-1', 'wb-novel', 'box-people'), card('card-2', 'wb-plan', null)], reads: ['Plan · in People', 'Ideas'] },
      { situation: 'a card on a whiteboard Panel deleted', cards: [card('card-1', 'wb-gone', null)], reads: [] },
      { situation: 'no card', cards: [], reads: [] },
    ])('lists $situation', async ({ cards, reads }) => {
      held.dashboards = [
        { id: 'dash-novel', name: 'Novel' },
        { id: 'dash-plan', name: 'Plan' },
      ];
      held.panels = [board('wb-novel', 'dash-novel', 'Plan'), board('wb-plan', 'dash-novel', 'Ideas')];
      held.whiteboards = { layouts: [], boxes: [box], cards, lineKinds: [], links: [], lines: [] };
      const user = await theForm();

      await user.click(screen.getByRole('tab', { name: /^Relations/ }));

      if (reads.length === 0) {
        expect(await screen.findByText('No parents, children, links or whiteboards yet.')).toBeVisible();
        return;
      }
      const relations = await screen.findByRole('region', { name: 'Relations' });
      const list = within(relations).getByRole('heading', { name: 'On whiteboards' }).nextElementSibling as HTMLElement;
      expect(within(list).getAllByRole('button').map((one) => one.textContent)).toEqual(reads);
    });

    it('goes to the card: its whiteboard Panel opened, with that card asked to be shown', async () => {
      held.dashboards = [{ id: 'dash-novel', name: 'Novel' }];
      held.panels = [board('wb-novel', 'dash-novel')];
      held.whiteboards = { layouts: [], boxes: [box], cards: [card('card-1', 'wb-novel', 'box-people')], lineKinds: [], links: [], lines: [] };
      const user = await theForm();
      await user.click(screen.getByRole('tab', { name: /^Relations/ }));

      await user.click(await screen.findByRole('button', { name: 'Plan · in People' }));

      expect(held.navigate).toHaveBeenCalledWith(
        expect.objectContaining({ to: '/w/$workspaceId/d/$dashboardId/whiteboard/$panelId', params: { workspaceId: 'ws-work', dashboardId: 'dash-novel', panelId: 'wb-novel' } }),
      );
      expect(cardWanted('wb-novel')).toBe('card-1');
    });
  });

  /** Links by kind ("Brainstorming: the whiteboard can't show how Items connect", issue 1831); which links the read carries is the API's. */
  describe('Relations groups links by kind and direction, and each opens', () => {
    const PEOPLE = anItem({ id: 'item-people', title: 'People' });
    const MENTOR = anItem({ id: 'item-mentor', title: 'Mentor' });
    const kind = (id: string, name: string, arrow: boolean, role: 'leads_to' | 'related' | null) => ({ id, name, style: 'solid' as const, colour: 'slate' as const, arrow, role });
    const link = (id: string, fromItemId: string, toItemId: string, kindId: string) => ({ id, fromItemId, toItemId, kindId, label: null });

    beforeEach(() => {
      held.children = [];
      held.open = vi.fn();
      held.whiteboards = {
        layouts: [],
        boxes: [],
        cards: [],
        lineKinds: [kind('k-leads', 'Leads to', true, 'leads_to'), kind('k-related', 'Related', false, 'related'), kind('k-blocks', 'Blocks', true, null)],
        links: [
          link('l1', 'item-1', PEOPLE.id, 'k-leads'),
          link('l2', MENTOR.id, 'item-1', 'k-leads'),
          link('l3', PEOPLE.id, 'item-1', 'k-related'),
          link('l4', MENTOR.id, 'item-1', 'k-blocks'),
          link('l5', PEOPLE.id, MENTOR.id, 'k-leads'),
        ],
        lines: [],
      };
    });

    it('lists where it leads, where it comes from, what it is related to, and an added kind each way, the count with them', async () => {
      const user = await theForm(anItem(), [PEOPLE, MENTOR]);

      await user.click(screen.getByRole('tab', { name: 'Relations · 4' }));

      const relations = await screen.findByRole('region', { name: 'Relations' });
      const groups = within(relations)
        .getAllByRole('heading')
        .map((heading) => [heading.textContent, within(heading.nextElementSibling as HTMLElement).getAllByRole('button').map((one) => one.textContent)]);
      expect(groups).toEqual([
        ['Leads to', ['People']],
        ['Comes from', ['Mentor']],
        ['Related', ['People']],
        ['Blocks (from)', ['Mentor']],
      ]);
    });

    it('opens the Item a link names', async () => {
      const user = await theForm(anItem(), [PEOPLE, MENTOR]);
      await user.click(screen.getByRole('tab', { name: /^Relations/ }));

      const relations = await screen.findByRole('region', { name: 'Relations' });
      await user.click(within(within(relations).getByRole('heading', { name: 'Comes from' }).nextElementSibling as HTMLElement).getByRole('button', { name: 'Mentor' }));

      expect(held.open).toHaveBeenCalledWith(MENTOR.id);
    });
  });
});

describe('Item editing', () => {
  describe('a title is one line of text, however it is typed on a phone', () => {
    const original = window.innerWidth;
    beforeEach(() => Object.defineProperty(window, 'innerWidth', { configurable: true, value: 390 }));
    afterEach(() => {
      Object.defineProperty(window, 'innerWidth', { configurable: true, value: original });
    });

    it('takes Enter as no line break and sends nothing, and a pasted line break as a space', async () => {
      await theForm(anItem({ title: 'Ask Novy' }));
      const title = screen.getByLabelText('Title');
      expect(title.tagName).toBe('TEXTAREA');

      // False where the key's own action, the line break, was stopped.
      expect(fireEvent.keyDown(title, { key: 'Enter' })).toBe(false);
      expect(held.send).not.toHaveBeenCalled();

      fireEvent.change(title, { target: { value: 'Ask Novy\nabout part 11' } });
      expect(title).toHaveValue('Ask Novy about part 11');
    });
  });
});

describe('Reading digest', () => {
  describe('an Item’s form says where its story came from, on any Panel', () => {
    const mail = (name: string, subject: string, ref: string, link: string | null = `https://mail.google.com/mail/?authuser=anna%40example.com#all/${ref}`) => ({
      name,
      subject,
      receivedAt: '2026-12-16T15:04:00.000Z',
      link,
      connectorId: 'gmail',
      sourceRef: ref,
    });
    const aStory = (over: Partial<DigestStory> = {}): DigestStory => ({
      itemId: 'item-1',
      rating: null,
      link: 'https://www.example.com/a/1',
      mails: [mail('Data Notes', 'Issue 12', 't1')],
      ...over,
    });

    /** Each line as drawn: the source's name, then its links' words. */
    const lines = () =>
      [...document.querySelectorAll<HTMLElement>('[data-source-line]')].map((line) => [
        line.querySelector('span')?.textContent,
        ...within(line)
          .queryAllByRole('link')
          .map((link) => link.textContent),
      ]);
    const theArticle = 'https://www.example.com/a/1';
    const post = (name: string, ref: string, link: string, votes: number | null = null) => ({ ...mail(name, 'A post', ref, link), place: true, votes });

    it.each([
      { situation: 'one newsletter', story: {}, reads: [['Data Notes', 'Read article', 'Open email']] },
      { situation: 'no article', story: { link: null }, reads: [['Data Notes', 'Open email']] },
      {
        situation: 'Hacker News, with its votes',
        story: { mails: [post('Hacker News', 'p1', 'https://news.example/item?id=1', 1700)] },
        reads: [['Hacker News, 1,700 votes', 'Read article', 'Open discussion']],
      },
      { situation: 'a site whose post is the article', story: { mails: [post('Secnotes', 'p1', theArticle)] }, reads: [['Secnotes', 'Read article']] },
      {
        situation: 'a site whose post is another page than the article',
        story: { mails: [post('Secnotes', 'p1', 'https://secnotes.example/p')] },
        reads: [['Secnotes', 'Read article', 'Open post']],
      },
      {
        situation: 'three sources',
        story: { mails: [mail('Data Notes', 'Issue 12', 't1'), mail('Weekly', 'Week 51', 't2'), post('Hacker News', 'p1', 'https://news.example/item?id=1', 312)] },
        reads: [
          ['Data Notes', 'Read article', 'Open email'],
          ['Weekly', 'Open email'],
          ['Hacker News, 312 votes', 'Open discussion'],
        ],
      },
      {
        situation: 'two sources with one address',
        story: { link: null, mails: [post('Secnotes', 'p1', 'https://secnotes.example/p'), post('Planet', 'p2', 'https://secnotes.example/p')] },
        reads: [['Secnotes', 'Open post'], ['Planet']],
      },
      { situation: 'a source without a web address', story: { link: null, mails: [mail('Data Notes', 'Issue 12', 't1', null)] }, reads: [['Data Notes']] },
      { situation: 'no web address anywhere', story: { link: 'javascript:alert(1)', mails: [mail('Data Notes', 'Issue 12', 't1', 'javascript:alert(2)')] }, reads: [['Data Notes']] },
    ])('links each address once, on the line of its source: $situation', async ({ story, reads }) => {
      held.stories = [aStory(story)];
      // On a Panel that is no digest's, which draws the same.
      held.panels = [aPanelNamed('p-own', 'Falcon')];
      held.filings = [{ panelId: 'p-own', itemId: 'item-1', position: 0 }];
      await theForm();

      expect(lines()).toEqual(reads);
      expect(screen.queryByText(/links to no article|Where it came from/)).toBeNull();
    });

    it('opens the email on a phone as its connector declares, a post as stored, and on a computer both as stored', async () => {
      held.phoneLinks = {
        gmail: { host: 'mail.google.com', path: '/mail/mu/mp/', mailboxParam: 'authuser', conversationFragment: 'cv/All Mail/', draftsFragment: 'tl/Drafts', notAConversationPrefix: 'message:' },
      };
      held.stories = [aStory({ mails: [mail('Data Notes', 'Issue 12', 't1'), post('Secnotes', 'p1', 'https://secnotes.example/p')] })];
      const opens = (name: string) => screen.getByRole('link', { name });
      vi.spyOn(navigator, 'userAgent', 'get').mockReturnValue('Mozilla/5.0 (Linux; Android 14) Chrome/126.0 Mobile Safari/537.36');
      await theForm();
      expect(opens('Read article')).toHaveAttribute('href', theArticle);
      expect(opens('Open email')).toHaveAttribute('href', 'https://mail.google.com/mail/mu/mp/?authuser=anna%40example.com#cv/All%20Mail/t1');
      expect(opens('Open post')).toHaveAttribute('href', 'https://secnotes.example/p');
      vi.restoreAllMocks();
      cleanup();

      await theForm();
      expect(opens('Open email')).toHaveAttribute('href', 'https://mail.google.com/mail/?authuser=anna%40example.com#all/t1');
    });

    it.each([
      { situation: 'a phone', width: 390 },
      { situation: 'a desk', width: 1280 },
    ])('draws Read, Really like and Not for me, in that order, under the text and before the Panels on $situation', async ({ width }) => {
      const original = window.innerWidth;
      Object.defineProperty(window, 'innerWidth', { configurable: true, value: width });
      try {
        held.stories = [aStory()];
        await theForm();

        const thumbs = await screen.findByRole('region', { name: 'Story' });
        expect(within(thumbs).getAllByRole('button').map((button) => button.textContent)).toEqual(['Read', 'Really like', 'Not for me']);
        const after = (first: Node, second: Node) => !!(first.compareDocumentPosition(second) & Node.DOCUMENT_POSITION_FOLLOWING);
        expect(after(screen.getByLabelText('Description'), thumbs)).toBe(true);
        expect(after(thumbs, await screen.findByRole('group', { name: 'On panels' }))).toBe(true);
      } finally {
        Object.defineProperty(window, 'innerWidth', { configurable: true, value: original });
      }
    });

    const story = () => within(screen.getByRole('region', { name: 'Story' }));

    it('shows the thumb that is on as pressed, and pressing it takes it off and leaves the form open', async () => {
      held.stories = [aStory({ rating: 'down' })];
      const user = await theForm();

      expect(story().getByRole('button', { name: 'Not for me' })).toHaveAttribute('aria-pressed', 'true');
      await user.click(story().getByRole('button', { name: 'Not for me' }));

      expect(sent()).toContainEqual(expect.objectContaining({ name: 'rate_story', payload: expect.objectContaining({ itemId: 'item-1', rating: null }) }));
      expect(held.close).not.toHaveBeenCalled();
    });

    it.each([
      { situation: 'Read', button: 'Read', sends: { name: 'set_done', payload: expect.objectContaining({ done: true }) }, undone: { name: 'set_done', payload: expect.objectContaining({ done: false }) }, says: 'marked done' },
      { situation: 'Really like', button: 'Really like', sends: { name: 'rate_story', payload: expect.objectContaining({ rating: 'up' }) }, undone: { name: 'rate_story', payload: expect.objectContaining({ rating: null, reopens: true }) }, says: 'really liked' },
      { situation: 'Not for me', button: 'Not for me', sends: { name: 'rate_story', payload: expect.objectContaining({ rating: 'down' }) }, undone: { name: 'rate_story', payload: expect.objectContaining({ rating: null, bringsBack: true }) }, says: 'dismissed' },
    ])('closes on $situation, asking for no ending, and offers Undo', async ({ button, sends, undone, says }) => {
      held.stories = [aStory()];
      // A Panel with two endings, which Done elsewhere asks about.
      held.stageLists = [{ id: 'list-1', stages: [], endings: [{ id: 'e1', name: 'Rejected', deleted: false }, { id: 'e2', name: 'Withdrew', deleted: false }] } as never];
      held.panels = [{ ...aPanelNamed('p-own', 'Falcon'), stageListId: 'list-1' }];
      held.filings = [{ panelId: 'p-own', itemId: 'item-1', position: 0 }];
      const user = await theForm(undefined, undefined, true);

      await user.click(story().getByRole('button', { name: button }));

      expect(held.close).toHaveBeenCalledTimes(1);
      expect(sent()).toContainEqual(expect.objectContaining(sends));
      // The open form hides the bar behind it from the accessibility tree, as a dialog does.
      expect(await screen.findByRole('status', { hidden: true })).toHaveTextContent(says);
      fireEvent.click(screen.getByRole('button', { name: 'Undo', hidden: true }));
      expect(sent()).toContainEqual(expect.objectContaining(undone));
    });

    it('has both thumbs and no Read on a finished story, and its Undo of Really like leaves it finished', async () => {
      held.stories = [aStory()];
      const user = await theForm(anItem({ id: 'item-1', completedAt: '2026-12-16T16:00:00.000Z' }), undefined, true);

      expect(story().queryByRole('button', { name: 'Read' })).toBeNull();
      expect(story().getByRole('button', { name: 'Not for me' })).toBeInTheDocument();
      await user.click(story().getByRole('button', { name: 'Really like' }));
      fireEvent.click(await screen.findByRole('button', { name: 'Undo', hidden: true }));

      expect(sent().at(-1)).toMatchObject({ name: 'rate_story', payload: { rating: null, reopens: false } });
    });

    const waits = () => {
      for (const name of ['Read', 'Really like', 'Not for me']) expect(story().getByRole('button', { name })).toBeDisabled();
    };

    it('waits for Save, and says so, while the form holds unsaved text', async () => {
      held.stories = [aStory()];
      const user = await theForm();
      expect(story().queryByText('Save your changes first')).toBeNull();
      await user.type(screen.getByRole('textbox', { name: 'Title' }), ' more');

      waits();
      expect(story().getByText('Save your changes first')).toBeInTheDocument();
    });

    it('waits for Save while the form holds a Panel not saved', async () => {
      held.stories = [aStory()];
      held.panels = [aPanelNamed('p-own', 'Falcon')];
      held.filings = [{ panelId: 'p-own', itemId: 'item-1', position: 0 }];
      const user = await theForm();
      await user.click(await screen.findByRole('button', { name: /Falcon/ }));

      waits();
    });

    describe('a press in a docked form waits for what is typed to be written', () => {
      /** A docked form with a word typed in its title, whose write is answered when told. */
      const typedInTheDock = async () => {
        held.itemFormPresentation = 'docked';
        held.stories = [aStory()];
        const user = await theForm();
        let answer: { lands: () => void; refused: () => void } | undefined;
        held.send.mockImplementation((...args: unknown[]) =>
          (args[0] as { name: string }).name === 'set_title'
            ? new Promise((settle, fail) => {
                answer = { lands: () => settle({ ok: true as const, applied: true }), refused: () => fail(new Error('refused')) };
              })
            : Promise.resolve({ ok: true as const, applied: true }),
        );
        await user.type(screen.getByRole('textbox', { name: 'Title' }), ' more');
        return { user, answer: () => answer! };
      };
      const names = () => sent().map((command) => command.name);

      it.each([
        { situation: 'Read', sends: 'set_done' },
        { situation: 'Really like', sends: 'rate_story' },
        { situation: 'Not for me', sends: 'rate_story' },
      ])('$situation: held until the text has landed, then sent once and the form closed', async ({ situation, sends }) => {
        const { user, answer } = await typedInTheDock();

        await user.click(story().getByRole('button', { name: situation }));
        expect(names()).toEqual(['set_title']);
        waits();
        expect(held.close).not.toHaveBeenCalled();

        await act(async () => answer().lands());
        await waitFor(() => expect(names()).toEqual(['set_title', sends]));
        expect(held.close).toHaveBeenCalledTimes(1);
      });

      it('keeps the form and leaves the story alone where the text is refused, however often it is pressed', async () => {
        const { user, answer } = await typedInTheDock();

        for (const time of [1, 2]) {
          await user.click(story().getByRole('button', { name: 'Read' }));
          await act(async () => answer().refused());
          await waitFor(() => expect(story().getByRole('button', { name: 'Read' })).toBeEnabled());
          expect(names()).toEqual(Array.from({ length: time }, () => 'set_title'));
        }

        expect(held.close).not.toHaveBeenCalled();
        expect((screen.getByRole('textbox', { name: 'Title' }) as HTMLTextAreaElement).value).toMatch(/ more$/);
      });

      it('waits for the second of two writes to one box, and for words typed while it waits', async () => {
        const { user, answer } = await typedInTheDock();
        const title = screen.getByRole('textbox', { name: 'Title' });
        await user.tab();
        const first = answer();
        await user.type(title, ' again');
        await user.tab();
        const second = answer();
        await act(async () => first.lands());

        await user.click(story().getByRole('button', { name: 'Read' }));
        expect(names()).toEqual(['set_title', 'set_title']);

        // Typed while the press waits: written too before anything closes.
        await user.type(title, ' and more');
        await act(async () => second.lands());
        await waitFor(() => expect(names()).toEqual(['set_title', 'set_title', 'set_title']));
        expect(held.close).not.toHaveBeenCalled();

        await act(async () => answer().lands());
        await waitFor(() => expect(names().at(-1)).toBe('set_done'));
        expect(held.close).toHaveBeenCalledTimes(1);
      });

      it('still marks the story, and closes nothing, where the form was left meanwhile', async () => {
        const { user, answer } = await typedInTheDock();
        await user.click(story().getByRole('button', { name: 'Read' }));

        cleanup();
        await act(async () => answer().refused());

        await waitFor(() => expect(names()).toContain('set_done'));
        expect(held.close).not.toHaveBeenCalled();
      });
    });

    it('draws no story for an Item that is no story', async () => {
      held.stories = [aStory({ itemId: 'item-2' })];
      await theForm();

      expect(screen.queryByRole('region', { name: 'Story' })).toBeNull();
      expect(screen.queryByRole('button', { name: 'Really like' })).toBeNull();
    });
  });
});