import type { ComponentProps } from 'react';
import { afterEach, beforeAll, beforeEach, describe, expect, it, onTestFinished, vi } from 'vitest';
import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { STARTING_GIVES_UP_AFTER_MS, type AgentRun, type Conversation, type Item, type Mailbox } from '@cockpit/shared';
import { changes } from '../../../src/api/changes';
import { CommandRefused } from '../../../src/api/client';
import { DraftRefused, makeADraft } from '../../../src/api/drafts';
import { DraftAsk } from '../../../src/components/DraftAsk';
import { ReplaceAsk } from '../../../src/components/ReplaceAsk';
import { ItemRow } from '../../../src/components/ItemRow';
import { HOLD_DRIFT_PX, HOLD_MS } from '../../../src/hold';
import { SWIPE_THRESHOLD_PX } from '../../../src/swipe';
import { askToFollowAnEmail } from '../../../src/followEmailAsk';
import { UndoWhatJustHappened } from '../../../src/undo';
import { DockedItemContext, type DockedItem } from '../../../src/itemForm';
import { useCommand, useSendCommand } from '../../../src/api/queries';
import { aClipboard } from '../support/clipboard';
import { chooseFromSubmenu, openSubmenu as openRowSubmenu, submenuEntries } from '../support/submenu';

/** The chip's usual proposal: a task on a Panel, sure of it. */
const ON_A_PANEL = {
  kind: 'panel' as const,
  target: 'Compliance questions',
  place: 'Day to day ▸ Compliance questions',
  reason: 'a compliance question',
  sureness: 'sure' as const,
};

/** A read of the Workspace, which the row never makes: what it draws is what the tab already holds. */
const readTheWorkspace = vi.hoisted(() => vi.fn(() => new Promise<never>(() => {})));

vi.mock('../../../src/api/queries', async (importOriginal) => ({
  whyNotDone: (await importOriginal<typeof import('../../../src/api/queries')>()).whyNotDone,
  useCommand: vi.fn(),
  useSendCommand: vi.fn(),
  snapshotQuery: (workspaceId: string) => ({ queryKey: ['snapshot', workspaceId], queryFn: readTheWorkspace }),
}));

// The first-time line in *How did it end?* is HowDidItEnd.test.tsx's, and whether it is due is tour/useHint.test.tsx's.
vi.mock('../../../src/tour/useHint', () => ({ useHint: () => ({ shown: false, settle: () => {} }) }));

// The draft's request, replaced at the client's edge: the row's part is which mailbox it names and what it draws meanwhile.
vi.mock('../../../src/api/drafts', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../../../src/api/drafts')>()),
  makeADraft: vi.fn(),
}));
const mockMakeADraft = vi.mocked(makeADraft);

// The window *Follow an email…* opens is drawn once, beside the app (components/FollowEmailWindow.test.tsx): the row's part is asking for it.
vi.mock('../../../src/followEmailAsk', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../../../src/followEmailAsk')>()),
  askToFollowAnEmail: vi.fn(),
}));
const mockAskToFollowAnEmail = vi.mocked(askToFollowAnEmail);

const mockUseCommand = vi.mocked(useCommand);
const mockUseSendCommand = vi.mocked(useSendCommand);

function anItem(overrides: Partial<Item> = {}): Item {
  return {
    id: 'item-1',
    tenantId: 'tenant-default',
    workspaceId: 'ws-work',
    workspaceDecided: true,
    source: 'internal',
    sourceId: null,
    sourceLink: null,
    sender: null,
    sourceTimestamp: null,
    title: 'Make appointment with Novy',
    capturedMessage: null,
    description: null,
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
    ...overrides,
  };
}

/** What the Workspace's snapshot calls each source, as the list hands it to every row (issue 927). */
const SOURCE_NAMES = { teams: 'Microsoft Teams', gmail: 'Gmail' };

/**
 * Renders one row and hands back the changes it asks for.
 *
 * `refused` answers every change with the server's refusal, and `unanswered`
 * leaves every change waiting for an answer that never comes - the two ways the
 * offer of an undo, made at the click, can still be taken back.
 */
function aRow({
  refused = false,
  unanswered = false,
  onMoveTo,
  onOpen,
  onMoveHere,
  item = anItem(),
  selecting,
  routingProposal,
  onAcceptRouting,
  mayBeADuplicate,
  onSettleNotADuplicate,
  dock,
  extra,
  followUpDays,
  replyDays,
}: {
  /** The days the account chose in Settings › Follow-ups, in the Workspace the tab holds; nothing held where absent. */
  followUpDays?: number;
  /** The days to answer a reply the account chose there, held the same way (issue 1952). */
  replyDays?: number;
  refused?: boolean;
  unanswered?: boolean;
  onMoveTo?: (from: HTMLElement | null) => void;
  onOpen?: () => void;
  onMoveHere?: () => void;
  item?: Item;
  selecting?: {
    picked: boolean;
    revealed: boolean;
    held: boolean;
    onPickAlone: () => void;
    onPick: (withShift: boolean) => void;
    onEndSelection: () => void;
  };
  routingProposal?: NonNullable<ComponentProps<typeof ItemRow>['routingProposal']>;
  onAcceptRouting?: () => void;
  mayBeADuplicate?: boolean;
  onSettleNotADuplicate?: () => void;
  dock?: DockedItem;
  /** Any other prop the row takes, such as the Panel entries. */
  extra?: Partial<React.ComponentProps<typeof ItemRow>>;
} = {}) {
  const mutate = vi.fn((_args: { name: string; payload: Record<string, unknown> }) =>
    unanswered
      ? new Promise<never>(() => {})
      : refused
        ? Promise.reject(new Error('That item is locked.'))
        : Promise.resolve({ ok: true as const, applied: true }),
  );
  const send = vi.fn(() => Promise.resolve({ ok: true as const, applied: true }));
  mockUseCommand.mockReturnValue({ mutate, mutateAsync: mutate, isPending: false } as never);
  mockUseSendCommand.mockReturnValue(send);
  const rendered = (selectingNow?: typeof selecting) => (
    <UndoWhatJustHappened>
      <ItemRow
        item={item}
        sourceNames={SOURCE_NAMES}
        workspaceId="ws-work"
        {...(onMoveTo ? { onMoveTo } : {})}
        {...(onOpen ? { onOpen } : {})}
        {...(onMoveHere ? { onMoveHere } : {})}
        {...(selectingNow ? { selecting: selectingNow } : {})}
        {...(routingProposal ? { routingProposal } : {})}
        {...(onAcceptRouting ? { onAcceptRouting } : {})}
        {...(mayBeADuplicate === undefined ? {} : { mayBeADuplicate })}
        {...(onSettleNotADuplicate ? { onSettleNotADuplicate } : {})}
        {...extra}
      />
    </UndoWhatJustHappened>
  );
  // The query client is what the row's own suggestions window reads through.
  const queries = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  // The Workspace as the tab holds it, where a case says what the account chose in Follow-ups.
  if (followUpDays !== undefined || replyDays !== undefined) queries.setQueryData(['snapshot', 'ws-work'], { followUpDays, replyDays });
  const withDock = (node: React.ReactNode) => (
    <QueryClientProvider client={queries}>
      <DockedItemContext.Provider value={dock ?? { openId: null, show: () => {} }}>
        {node}
      </DockedItemContext.Provider>
    </QueryClientProvider>
  );
  const { rerender } = render(withDock(rendered(selecting)));
  return {
    mutate,
    send,
    /** Re-renders the same row with a different `selecting`, in place. */
    rerenderSelecting: (next: typeof selecting) => rerender(withDock(rendered(next))),
  };
}

/**
 * A finger down, across and off the row.
 *
 * Synthetic events, so what this proves is that the handlers are attached and
 * hand their numbers to the right decision - not that a thumb can do it, which
 * jsdom cannot say anything about at all. The rules themselves are
 * tests/unit/swipe.test.ts and the gesture is tests/e2e/triage.test.ts.
 */
function swipe({
  dx,
  dy = 0,
  pointerType = 'touch',
  pointerId = 1,
}: { dx: number; dy?: number; pointerType?: string; pointerId?: number }) {
  const row = screen.getByRole('listitem');
  fireEvent.pointerDown(row, { pointerType, pointerId, clientX: 0, clientY: 0 });
  fireEvent.pointerMove(row, { pointerType, pointerId, clientX: dx, clientY: dy });
  fireEvent.pointerUp(row, { pointerType, pointerId, clientX: dx, clientY: dy });
}

/**
 * The same, stopped with the finger still down, which is where the row says
 * what letting go would do.
 */
function swipeAndHold({
  dx,
  dy = 0,
  pointerType = 'touch',
  pointerId = 1,
}: { dx: number; dy?: number; pointerType?: string; pointerId?: number }) {
  const row = screen.getByRole('listitem');
  fireEvent.pointerDown(row, { pointerType, pointerId, clientX: 0, clientY: 0 });
  fireEvent.pointerMove(row, { pointerType, pointerId, clientX: dx, clientY: dy });
}

const lift = (row: HTMLElement, dx: number) =>
  fireEvent.pointerUp(row, { pointerType: 'touch', pointerId: 1, clientX: dx, clientY: 0 });

/**
 * The band a swipe uncovers, or null while nothing is being named.
 *
 * A direct child of the `li`, which is what tells it from everything else the
 * row draws: the row's own contents live inside the wrapper that slides.
 */
const namedByTheRow = () =>
  screen.getByRole('listitem').querySelector(':scope > span[aria-hidden="true"]');

/**
 * The part of the row that slides under a finger, which is not the `li` itself.
 *
 * A direct child, like the band above: the `li` holds exactly two things, and
 * asking for the first `div` anywhere beneath it would happily return some
 * wrapper nested deeper - which is how the transform assertions went vacuous
 * when the transform moved off the `li` in the first place.
 */
const theSlidingPart = () => screen.getByRole('listitem').querySelector(':scope > div');

const past = SWIPE_THRESHOLD_PX + 10;

async function choose(user: ReturnType<typeof userEvent.setup>, option: string) {
  await user.click(screen.getByLabelText('Item actions'));
  await user.click(await screen.findByText(option));
}

const STATES = ['To do', 'In progress', 'Done'];

/**
 * Picks a state from the menu already open, by keyboard: arrow-right opens
 * Status, arrow-down walks to the state, Enter chooses it. A pointer moving
 * from the Status row onto its submenu is not reproducible in jsdom, which has
 * no layout for Radix's pointer-grace area to measure, so the tap is the
 * browser pass's (tests/e2e/triage.test.ts).
 */
async function chooseStatusOpen(user: ReturnType<typeof userEvent.setup>, state: string) {
  (await screen.findByRole('menuitem', { name: /^Status/ })).focus();
  await user.keyboard('{ArrowRight}');
  await screen.findAllByRole('menuitemradio');
  for (let step = 0; step < STATES.indexOf(state); step += 1) await user.keyboard('{ArrowDown}');
  await user.keyboard('{Enter}');
}

/** Opens a submenu of the menu already open (Email, Status), by keyboard, and waits for its first entry. */
async function openSubmenu(user: ReturnType<typeof userEvent.setup>, trigger: RegExp, firstEntry: RegExp | string) {
  (await screen.findByRole('menuitem', { name: trigger })).focus();
  await user.keyboard('{ArrowRight}');
  await screen.findByRole('menuitem', { name: firstEntry });
}

/** Opens the menu from the three dots and picks an entry under Email ▸ (Write…, Reply…). */
async function chooseEmail(user: ReturnType<typeof userEvent.setup>, entry: string | RegExp = 'Write…') {
  await user.click(screen.getByLabelText('Item actions'));
  await openSubmenu(user, /^Email/, entry);
  await user.click(screen.getByRole('menuitem', { name: entry }));
}

/** Opens the menu from the three dots and picks an entry under Status ▸ below the statuses (Wait for reply…, Wait again…, Stop waiting). */
async function chooseWait(user: ReturnType<typeof userEvent.setup>, entry: string) {
  await user.click(screen.getByLabelText('Item actions'));
  await openSubmenu(user, /^Status/, entry);
  await user.click(screen.getByRole('menuitem', { name: entry }));
}

/** Opens the menu from the three dots and picks one of Status's states. */
async function chooseStatus(user: ReturnType<typeof userEvent.setup>, state: string) {
  await user.click(screen.getByLabelText('Item actions'));
  await chooseStatusOpen(user, state);
}

/**
 * Hovers a label that is drawn in the width given.
 *
 * The widths are put on the element because jsdom has no layout engine and
 * reports every element as zero-sized, so what this proves is the wiring -
 * that the hover measures the label itself and hands the two widths to the
 * rule. The rule is tests/unit/cutOff.test.ts, and that a real browser really
 * does cut a long title in a narrow column is tests/e2e/inbox.test.ts.
 *
 * Shared by every truncatable text the row draws - the title and, since
 * "Say which other panels an item is also in, after its title" (issue 466),
 * the "also in…" text beside it - because both use the same mechanism.
 */
async function hoverLabel(
  user: ReturnType<typeof userEvent.setup>,
  label: HTMLElement,
  drawn: { scrollWidth: number; clientWidth: number },
) {
  Object.defineProperty(label, 'scrollWidth', {
    value: drawn.scrollWidth,
    configurable: true,
  });
  Object.defineProperty(label, 'clientWidth', {
    value: drawn.clientWidth,
    configurable: true,
  });
  await user.hover(label);
}

/**
 * Answers the row's one question about the screen - whether it is 768px or
 * wider (`roomForTheInbox.ts`) - as a screen of this width would. jsdom has no
 * `matchMedia`, which the app reads as a phone, so a test about either shape
 * says which it is on.
 */
function onAScreen(width: number) {
  vi.stubGlobal('matchMedia', (query: string) => ({
    matches: width >= Number(/min-width: (\d+)px/.exec(query)?.[1]),
    media: query,
    addEventListener: () => {},
    removeEventListener: () => {},
  }));
}
const A_PHONE = 390;
const A_DESK = 1280;

describe('Triage', () => {
  describe("an item's menu offers only what the app does, for that row's own item", () => {
    it('Dismiss', async () => {
      const user = userEvent.setup();
      const { mutate } = aRow();

      await choose(user, 'Dismiss');

      expect(mutate).toHaveBeenCalledTimes(1);
      const [asked] = mutate.mock.calls[0]!;
      expect(asked.name).toBe('set_dismissed');
      expect(asked.payload.dismissed).toBe(true);
      expect(asked.payload.itemId).toBe('item-1');
    });

    it.each([
      { state: 'Done', name: 'set_done', field: 'done' },
      { state: 'In progress', name: 'set_started', field: 'started' },
    ])('choosing $state in the Status submenu sends $name', async ({ state, name, field }) => {
      const user = userEvent.setup();
      const { mutate } = aRow();

      await chooseStatus(user, state);

      expect(mutate).toHaveBeenCalledTimes(1);
      const [asked] = mutate.mock.calls[0]!;
      expect(asked.name).toBe(name);
      expect(asked.payload[field]).toBe(true);
      expect(asked.payload.itemId).toBe('item-1');
    });

    it('reads the status it is in, ticks it, and sends To do to clear the start once the item is started', async () => {
      const user = userEvent.setup();
      const { mutate } = aRow({ item: anItem({ startedAt: '2026-09-04T10:00:00.000Z' }) });

      await user.click(screen.getByRole('button', { name: 'Item actions' }));
      const row = await screen.findByRole('menuitem', { name: /^Status/ });
      expect(row).toHaveTextContent('In progress');
      row.focus();
      await user.keyboard('{ArrowRight}');
      expect(await screen.findByRole('menuitemradio', { name: 'In progress' })).toBeChecked();
      expect(screen.getByRole('menuitemradio', { name: 'To do' })).not.toBeChecked();

      await user.keyboard('{Enter}');

      expect(mutate).toHaveBeenCalledTimes(1);
      const [asked] = mutate.mock.calls[0]!;
      expect(asked.name).toBe('set_started');
      expect(asked.payload.started).toBe(false);
    });

    it('reads To do for an item not started, and changes nothing on choosing the state it is already in', async () => {
      const user = userEvent.setup();
      const { mutate } = aRow();

      await user.click(screen.getByRole('button', { name: 'Item actions' }));
      expect(await screen.findByRole('menuitem', { name: /^Status/ })).toHaveTextContent('To do');
      await chooseStatusOpen(user, 'To do');

      expect(mutate).not.toHaveBeenCalled();
      expect(screen.queryByRole('status')).toBeNull();
    });

    it('opens the three statuses by arrow-right and chooses one by arrows and Enter', async () => {
      const user = userEvent.setup();
      const { mutate } = aRow();

      await user.click(screen.getByRole('button', { name: 'Item actions' }));
      const row = await screen.findByRole('menuitem', { name: /^Status/ });
      row.focus();
      await user.keyboard('{ArrowRight}');
      expect(await screen.findAllByRole('menuitemradio')).toHaveLength(3);
      await user.keyboard('{ArrowDown}{Enter}');

      expect(mutate).toHaveBeenCalledTimes(1);
      expect(mutate.mock.calls[0]![0].name).toBe('set_started');
    });

    it.each(['Mark In progress', 'Mark done', 'Back to To do'])(
      'has no separate %s entry',
      async (option) => {
        const user = userEvent.setup();
        aRow();

        await user.click(screen.getByRole('button', { name: 'Item actions' }));

        expect(await screen.findByRole('menuitem', { name: /^Status/ })).toBeVisible();
        expect(screen.queryByRole('menuitem', { name: option })).toBeNull();
      },
    );

    // The four the app stopped having ("An item is either yours to deal with or
    // finished with", issue 154). Named rather than counted, so the rule says
    // which entries went rather than how many.
    it.each(['Make it a task', 'Waiting on someone', 'Snooze a week', 'Goal for today'])(
      'no longer offers %s',
      async (option) => {
        const user = userEvent.setup();
        aRow();

        await user.click(screen.getByRole('button', { name: 'Item actions' }));

        // The menu is open - without this, an entry that is absent because
        // nothing opened would read the same as one that is gone on purpose.
        expect(screen.getByRole('menuitem', { name: /^Status/ })).toBeVisible();
        expect(screen.queryByRole('menuitem', { name: option })).toBeNull();
      },
    );
  });

  describe('a swipe that acts sends its change; one that stops short puts the row back', () => {
    it('dismisses on a swipe left that went far enough', () => {
      const { mutate } = aRow();

      swipe({ dx: -past });

      expect(mutate).toHaveBeenCalledTimes(1);
      expect(mutate.mock.calls[0]![0].payload.dismissed).toBe(true);
    });

    it('opens the same picker Move to… opens, on a swipe right', () => {
      const asked = vi.fn();
      aRow({ onMoveTo: asked });

      swipe({ dx: past });

      expect(asked).toHaveBeenCalledTimes(1);
    });

    it('sends nothing when the gesture meant nothing', () => {
      // One case, not one per way of meaning nothing: they are the same branch
      // here, and which distances mean nothing is
      // apps/web/tests/unit/swipe.test.ts's rule rather than this one's.
      const asked = vi.fn();
      const { mutate } = aRow({ onMoveTo: asked });

      swipe({ dx: SWIPE_THRESHOLD_PX - 10 });

      expect(mutate).not.toHaveBeenCalled();
      expect(asked).not.toHaveBeenCalled();
    });

    describe('the swipe belongs to the finger that started it', () => {
      // A finger resting on the row mid-swipe used to overwrite where the
      // gesture began, and the release was then measured from the wrong place.
      // Two halves hold it: the second finger is not taken for the first, and
      // only the finger that started can end it.
      const down = (row: HTMLElement, pointerId: number, clientX: number) =>
        fireEvent.pointerDown(row, { pointerType: 'touch', pointerId, clientX, clientY: 0 });
      const move = (row: HTMLElement, pointerId: number, clientX: number) =>
        fireEvent.pointerMove(row, { pointerType: 'touch', pointerId, clientX, clientY: 0 });
      const up = (row: HTMLElement, pointerId: number, clientX: number) =>
        fireEvent.pointerUp(row, { pointerType: 'touch', pointerId, clientX, clientY: 0 });

      it('carries on when a second finger lands on the row', () => {
        const { mutate } = aRow();
        const row = screen.getByRole('listitem');

        down(row, 1, 0);
        move(row, 1, -past);
        down(row, 2, 300);
        up(row, 1, -past);

        expect(mutate).toHaveBeenCalledTimes(1);
        expect(mutate.mock.calls[0]![0].payload.dismissed).toBe(true);
      });

      // A control that opens a menu when touched keeps the touch; every other control lets a swipe start on it (issue 2468).
      const FROM_THE_LINK = { source: 'gmail', sender: 'Anna', sourceLink: 'https://mail.google.com/mail/#all/t-1' } as const;
      it.each([
        {
          starts: 'the suggestion chip',
          set: (asked: () => void) => aRow({ routingProposal: ON_A_PANEL, onAcceptRouting: () => {}, onMoveTo: asked }),
          on: () => screen.getByRole('button', { name: /^On Compliance questions/ }),
          dx: -past,
          expected: 'dismissed',
        },
        {
          starts: 'the source link',
          set: (asked: () => void) => aRow({ item: anItem(FROM_THE_LINK), onMoveTo: asked }),
          on: () => screen.getByRole('link'),
          dx: past,
          expected: 'filing',
        },
        {
          starts: 'the fold arrow of an Item holding Items',
          set: (asked: () => void) => aRow({ item: anItem({ childrenCount: 2 }), onMoveTo: asked }),
          on: async () => screen.findByRole('button', { name: /^Unfold / }),
          dx: -past,
          expected: 'dismissed',
        },
        {
          starts: '⋮',
          set: (asked: () => void) => aRow({ onMoveTo: asked }),
          on: () => screen.getByLabelText('Item actions'),
          dx: -past,
          expected: 'nothing',
        },
        {
          starts: 'the waiting pill',
          set: (asked: () => void) => aRow({ item: anItem({ waitingSince: '2026-09-14T09:00:00.000Z' }), onMoveTo: asked }),
          on: () => screen.getByRole('button', { name: /^Waiting since/ }),
          dx: -past,
          expected: 'nothing',
        },
      ])('a swipe that starts on $starts comes to $expected', async ({ set, on, dx, expected }) => {
        // The menus open on pointerdown and take the row out of the accessibility tree, so the row is held before the press.
        const filing = vi.fn();
        const { mutate } = set(filing);
        const row = screen.getByRole('listitem');
        const control = await on();

        fireEvent.pointerDown(control, { pointerType: 'touch', pointerId: 1, clientX: 0, clientY: 0 });
        fireEvent.pointerMove(control, { pointerType: 'touch', pointerId: 1, clientX: dx, clientY: 0 });
        fireEvent.pointerUp(row, { pointerType: 'touch', pointerId: 1, clientX: dx, clientY: 0 });

        expect(mutate.mock.calls.filter(([call]) => call.payload.dismissed === true)).toHaveLength(expected === 'dismissed' ? 1 : 0);
        expect(filing).toHaveBeenCalledTimes(expected === 'filing' ? 1 : 0);
      });

      describe('a swipe that started on the chip or the link does only what the swipe does', () => {
        const swipeFrom = (control: HTMLElement, dx: number) => {
          fireEvent.pointerDown(control, { pointerType: 'touch', pointerId: 1, clientX: 0, clientY: 0 });
          fireEvent.pointerMove(control, { pointerType: 'touch', pointerId: 1, clientX: dx, clientY: 0 });
          fireEvent.pointerUp(control, { pointerType: 'touch', pointerId: 1, clientX: dx, clientY: 0 });
        };

        it('takes no suggestion from the click that follows a swipe left from the chip', () => {
          const onAcceptRouting = vi.fn();
          const { mutate } = aRow({ routingProposal: ON_A_PANEL, onAcceptRouting });
          const chip = screen.getByRole('button', { name: /^On Compliance questions/ });

          swipeFrom(chip, -past);
          fireEvent.click(chip);

          expect(mutate.mock.calls.filter(([call]) => call.payload.dismissed === true)).toHaveLength(1);
          expect(onAcceptRouting).not.toHaveBeenCalled();
        });

        it('opens the window once, and keeps the link from being followed, after a swipe right from the link', () => {
          const asked = vi.fn();
          aRow({ item: anItem(FROM_THE_LINK), onMoveTo: asked });
          const link = screen.getByRole('link');

          swipeFrom(link, past);
          const followed = fireEvent.click(link);

          expect(asked).toHaveBeenCalledTimes(1);
          // `fireEvent` answers false when something called preventDefault.
          expect(followed).toBe(false);
        });

        it('still takes a tap on the chip and follows a tap on the link', () => {
          const onAcceptRouting = vi.fn();
          aRow({ item: anItem(FROM_THE_LINK), routingProposal: ON_A_PANEL, onAcceptRouting });
          const chip = screen.getByRole('button', { name: /^On Compliance questions/ });
          const link = screen.getByRole('link');

          swipeFrom(chip, 2);
          fireEvent.click(chip);
          swipeFrom(link, 2);
          const followed = fireEvent.click(link);

          expect(onAcceptRouting).toHaveBeenCalledOnce();
          expect(followed).toBe(true);
        });
      });

      it('is not ended by a finger that was not making it', () => {
        const asked = vi.fn();
        const { mutate } = aRow({ onMoveTo: asked });
        const row = screen.getByRole('listitem');

        down(row, 1, 0);
        down(row, 2, 300);
        // The second finger lifts far from where the first went down, which is
        // the whole distance a swipe rightward would need - so without the
        // check this opens the picker for a gesture nobody made.
        up(row, 2, 300);

        expect(asked).not.toHaveBeenCalled();
        expect(mutate).not.toHaveBeenCalled();
      });
    });
  });

  // File… on an Inbox row ("Inbox filing suggestions: putting a note inside an Item or merging it is buried in the row menu", issue 2039).
  describe('an Inbox row says File… where a Panel row says Move to…, and every way in opens the same window', () => {
    it('names File… in its swipe band, its menu and the key that opens it', async () => {
      const user = userEvent.setup();
      onAScreen(A_DESK);
      aRow({ onMoveTo: vi.fn(), extra: { asksToFile: true, inInbox: true } });

      swipeAndHold({ dx: 160 });
      expect(namedByTheRow()?.textContent).toBe('File…');
      lift(screen.getByRole('listitem'), 160);
      await user.click(screen.getByLabelText('Item actions'));

      const entry = await screen.findByRole('menuitem', { name: 'File…' });
      expect(entry).toHaveAttribute('data-key', 'M');
      expect(screen.queryByRole('menuitem', { name: 'Move to…' })).toBeNull();
    });

    it('opens File… from the chip, handing over the chip, and files nothing', async () => {
      const user = userEvent.setup();
      const opened = vi.fn();
      const taken = vi.fn();
      aRow({
        onMoveTo: opened,
        routingProposal: ON_A_PANEL,
        onAcceptRouting: taken,
        extra: { asksToFile: true },
      });

      await user.click(screen.getByRole('button', { name: /Compliance questions/ }));

      expect(opened).toHaveBeenCalledWith(screen.getByRole('button', { name: /Compliance questions/ }));
      expect(taken).not.toHaveBeenCalled();
    });

    it('still takes the proposal when the chip is pressed on a row that is not an Inbox row’s', async () => {
      const user = userEvent.setup();
      const taken = vi.fn();
      aRow({
        onMoveTo: vi.fn(),
        routingProposal: ON_A_PANEL,
        onAcceptRouting: taken,
      });

      await user.click(screen.getByRole('button', { name: /Compliance questions/ }));

      expect(taken).toHaveBeenCalledTimes(1);
    });
  });

  describe('a row being swiped names the action, and stops naming it when the gesture ends', () => {
    // What the words are for each distance is apps/web/tests/unit/swipe.test.ts;
    // what is only true here is that the row draws them at all, and takes them
    // away again on every way a gesture can finish.
    // A word half off the edge is worse than no word, so a band too narrow to
    // hold one carries the mark alone - which is why the wide cases are what
    // say the words and the narrow ones say none.
    it.each([
      { situation: 'swiped right, barely', dx: 20, named: '' },
      { situation: 'swiped right, far enough to act but too narrow to read', dx: past, named: '' },
      { situation: 'swiped right, wide enough for the word', dx: 160, named: 'Move to…' },
      { situation: 'swiped left, barely', dx: -20, named: '' },
      { situation: 'swiped left, wide enough for the word', dx: -160, named: 'Dismiss' },
    ])('$situation', ({ dx, named }) => {
      aRow({ onMoveTo: vi.fn() });

      swipeAndHold({ dx });

      const band = namedByTheRow();
      expect(band).not.toBeNull();
      expect(band?.textContent).toBe(named);
    });

    it('says nothing to a thumb that is scrolling the list past it', () => {
      aRow({ onMoveTo: vi.fn() });

      swipeAndHold({ dx: 40, dy: 90 });

      expect(namedByTheRow()).toBeNull();
    });

    it.each([
      { situation: 'the finger lifts', finish: (row: HTMLElement) => lift(row, -past) },
      {
        // A scroll the browser decided was a scroll after all is no swipe at
        // all, and a band left behind would name an action nothing took.
        situation: 'the browser takes the gesture over',
        finish: (row: HTMLElement) =>
          fireEvent.pointerCancel(row, { pointerType: 'touch', pointerId: 1 }),
      },
    ])('says nothing once $situation', ({ finish }) => {
      aRow({ onMoveTo: vi.fn() });
      const row = screen.getByRole('listitem');

      swipeAndHold({ dx: -past });
      expect(namedByTheRow()).not.toBeNull();

      finish(row);

      expect(namedByTheRow()).toBeNull();
    });

    describe('a row with nowhere to move it, as on a Filter panel, takes no swipe right', () => {
      it('uncovers no strip and does not slide, however far it is swiped', () => {
        aRow();

        swipeAndHold({ dx: 160 });

        expect(namedByTheRow()).toBeNull();
        expect(theSlidingPart()).not.toHaveStyle({ transform: 'translateX(160px)' });
      });

      it('still names Dismiss for a swipe left, and dismisses on release', () => {
        const { mutate } = aRow();

        swipeAndHold({ dx: -160 });
        expect(namedByTheRow()?.textContent).toBe('Dismiss');
        lift(screen.getByRole('listitem'), -160);

        expect(mutate.mock.calls[0]![0].payload.dismissed).toBe(true);
      });
    });

    it('says nothing to a mouse, which never swipes', () => {
      aRow({ onMoveTo: vi.fn() });

      swipeAndHold({ dx: -past, pointerType: 'mouse' });

      expect(namedByTheRow()).toBeNull();
    });

    it('leaves a mouse alone, because a desktop row is dragged rather than swiped', () => {
      const asked = vi.fn();
      const { mutate } = aRow({ onMoveTo: asked });

      swipe({ dx: -past, pointerType: 'mouse' });

      expect(mutate).not.toHaveBeenCalled();
      expect(asked).not.toHaveBeenCalled();
    });
  });

  describe('what just happened can be put back, until the offer runs out', () => {
    it('offers a dismissal back, as the same change turned round', async () => {
      const user = userEvent.setup();
      const { send } = aRow();

      await choose(user, 'Dismiss');
      expect(screen.getByRole('status')).toHaveTextContent(
        '“Make appointment with Novy” dismissed',
      );
      await user.click(screen.getByRole('button', { name: 'Undo' }));

      // Nothing about the row is read to build the way back, which is what
      // stops a dismissal putting back the wrong thing.
      expect(send).toHaveBeenCalledWith(
        expect.objectContaining({
          name: 'set_dismissed',
          payload: expect.objectContaining({ itemId: 'item-1', dismissed: false }),
        }),
      );
    });

    it('offers a finish back, as the same change turned round', async () => {
      const user = userEvent.setup();
      const { send } = aRow();

      await chooseStatus(user, 'Done');
      expect(screen.getByRole('status')).toHaveTextContent(
        '“Make appointment with Novy” marked done',
      );
      await user.click(screen.getByRole('button', { name: 'Undo' }));

      expect(send).toHaveBeenCalledWith(
        expect.objectContaining({
          name: 'set_done',
          payload: expect.objectContaining({ itemId: 'item-1', done: false }),
        }),
      );
    });

    describe('the row’s own ✓ marks it done the way the menu’s Done does, and offers it back', () => {
      const situations = [
        { situation: 'a row on a panel with nothing else to say', item: anItem(), extra: {} },
        {
          situation: 'an item that was started',
          item: anItem({ startedAt: '2026-08-12T11:00:00.000Z' }),
          extra: {},
        },
      ];

      it.each(situations)('$situation', async ({ item, extra }) => {
        const user = userEvent.setup();
        const { mutate, send } = aRow({ item, extra });

        const mark = screen.getByRole('button', { name: 'Mark done' });
        expect(mark).toHaveAttribute('title', 'Mark done · right-click for other statuses');
        await user.click(mark);

        expect(mutate).toHaveBeenCalledWith(
          expect.objectContaining({
            name: 'set_done',
            payload: expect.objectContaining({ itemId: 'item-1', done: true }),
          }),
        );
        expect(screen.getByRole('status')).toHaveTextContent(
          '“Make appointment with Novy” marked done',
        );
        await user.click(screen.getByRole('button', { name: 'Undo' }));
        expect(send).toHaveBeenCalledWith(
          expect.objectContaining({
            name: 'set_done',
            payload: expect.objectContaining({ itemId: 'item-1', done: false }),
          }),
        );
      });
    });

    describe('the offer is made at the click, before the server has answered', () => {
      it.each([
        { situation: 'a dismissal', pick: (user: ReturnType<typeof userEvent.setup>) => choose(user, 'Dismiss'), said: 'dismissed' },
        { situation: 'a finish', pick: (user: ReturnType<typeof userEvent.setup>) => chooseStatus(user, 'Done'), said: 'marked done' },
      ])('$situation', async ({ pick, said }) => {
        const user = userEvent.setup();
        aRow({ unanswered: true });

        await pick(user);

        expect(screen.getByRole('status')).toHaveTextContent(`“Make appointment with Novy” ${said}`);
        expect(screen.getByRole('button', { name: 'Undo' })).toBeVisible();
      });
    });

    it('says why in the undo bar when the server refuses starting work', async () => {
      const user = userEvent.setup();
      aRow({ refused: true });

      await chooseStatus(user, 'In progress');

      expect(await screen.findByText(/was not moved\./)).toBeVisible();
    });

    describe('the offer is taken back when the server refuses the change', () => {
      it.each([
        { situation: 'a dismissal', pick: (user: ReturnType<typeof userEvent.setup>) => choose(user, 'Dismiss') },
        { situation: 'a finish', pick: (user: ReturnType<typeof userEvent.setup>) => chooseStatus(user, 'Done') },
      ])('$situation', async ({ pick }) => {
        const user = userEvent.setup();
        aRow({ refused: true });

        await pick(user);

        await waitFor(() => expect(screen.queryByRole('status')).toBeNull());
      });
    });
  });

});

describe('Triage', () => {
  describe('an Inbox row says where it came from', () => {
    afterEach(() => {
      vi.unstubAllGlobals();
    });

    it('carries neither the mark nor the word the status had', () => {
      mockUseCommand.mockReturnValue({ mutate: vi.fn(), isPending: false } as never);
      render(<ItemRow item={anItem({})} workspaceId="ws-work" />);

      // The dot at the head of the row and the word under the title were the
      // status's two places, and both went to the type ("An item is either
      // yours to deal with or finished with", issue 154).
      expect(screen.queryByText('To process')).toBeNull();
      // An Item written here has no source to name, so the row draws no source line.
      expect(screen.queryByText(/Own/)).toBeNull();
    });

    it.each([
      { situation: 'an app captured', item: { source: 'mcp', sender: 'Claude' }, shows: 'Claude' },
      // Named by what the Workspace calls the source, never by its id ("Take
      // source names out of the shared contract", issue 927).
      { situation: 'came from Teams', item: { source: 'teams', sender: 'Ada' }, shows: 'Microsoft Teams · Ada' },
      { situation: 'came from Gmail', item: { source: 'gmail', sender: 'Anna' }, shows: 'Gmail · Anna' },
      // A source the environment no longer registers reads as its id (issue 925).
      { situation: 'came from a source nothing names', item: { source: 'outlook', sender: 'Anna' }, shows: 'outlook · Anna' },
      {
        situation: 'came from Teams, in a copy kept from before the names were carried',
        item: { source: 'teams', sender: 'Ada' },
        names: undefined,
        shows: 'teams · Ada',
      },
    ] as const)('an item that $situation says $shows where the source goes', ({ item, shows, ...rest }) => {
      mockUseCommand.mockReturnValue({ mutate: vi.fn(), isPending: false } as never);
      const names = 'names' in rest ? rest.names : SOURCE_NAMES;
      render(<ItemRow item={anItem({ ...item })} sourceNames={names} workspaceId="ws-work" />);

      expect(screen.getByText(shows)).toBeInTheDocument();
      expect(screen.queryByText(/mcp/)).toBeNull();
    });
  });
});

/**
 * F1: the row's own wiring. What a label *is* is a pure decision proved in
 * packages/shared/tests/unit/domain/item.test.ts; what is asked here is that
 * the row asks it, and that the two ways into the form both ask for this item.
 */
describe('Item editing', () => {
  describe('a row shows the label the item has, and says whether there is more written about it', () => {
    it('says an item nobody has named is untitled, rather than borrowing what was captured', () => {
      aRow({ item: anItem({ title: '', capturedMessage: 'Ask Novy about part 11' }) });

      expect(screen.getByRole('listitem')).toHaveTextContent('Untitled');
    });

    it('draws no mark for a description: the form is where it is read', () => {
      aRow({ item: anItem({ description: 'Tolerances' }) });

      expect(screen.queryByLabelText('Has a description')).toBeNull();
    });

    /**
     * "Point a copy at its master, and retire the Repeats chip" (issue 1450): the
     * list hands the row the rule of the recurring item its Item is a copy of,
     * none for an Item that is no copy.
     */
    it.each([
      { situation: 'a copy of a weekly recurring item from a Monday', recurring: { frequency: 'weekly' as const, nextOn: '2026-11-02', dueAfterDays: null }, hover: 'Recurring weekly on Monday' },
      { situation: 'a copy of a daily recurring item', recurring: { frequency: 'daily' as const, nextOn: '2026-11-02', dueAfterDays: 3 }, hover: 'Recurring daily' },
      { situation: 'an Item that is no copy', recurring: null, hover: null },
    ])('wears a ↻ naming how often it recurs for $situation', ({ recurring, hover }) => {
      aRow({ extra: { recurring } });

      const mark = screen.queryByRole('img', { name: /^Recurring/ });
      expect(mark?.getAttribute('title') ?? null).toBe(hover);
      expect(mark === null ? null : mark.textContent).toBe(hover === null ? null : '↻');
    });

    /**
     * "Offer the other readings when a captured note says two things" (issue
     * 297): the row carries one quiet mark and nothing else, so the common
     * case - no readings, which is most notes - draws exactly the row it
     * always did.
     */
    const AN_ALTERNATE_READING = [
      { title: 'Call in January', description: '', meaning: "'jan' is short for January" },
    ];

    it.each([
      { situation: 'an item with another reading', readings: AN_ALTERNATE_READING, settled: null, marked: true },
      { situation: 'an item with none', readings: null, settled: null, marked: false },
      {
        situation: 'an item whose texts are already settled',
        readings: AN_ALTERNATE_READING,
        settled: '2026-08-12T10:00:00.000Z',
        marked: false,
      },
    ])('$situation', ({ readings, settled, marked }) => {
      aRow({ item: anItem({ readings, textsSettledAt: settled }) });

      expect(screen.queryByLabelText('Reads more than one way') !== null).toBe(marked);
    });

    /**
     * "Flag a captured note that says what another one already said" (issue
     * 407): the row says a note may be repeating another and nothing about
     * which one, exactly as the readings mark above says nothing about the
     * readings. Whether it is repeating anything is the list's answer and not
     * the row's - which is what this proves, by drawing both answers.
     */
    it.each([
      { situation: 'an item that may be saying what another one already said', flagged: true },
      { situation: 'an item that is saying something of its own', flagged: false },
    ])('$situation', ({ flagged }) => {
      aRow({ mayBeADuplicate: flagged });

      expect(screen.queryByText('Duplicate?') !== null).toBe(flagged);
    });

    /**
     * "Say a flagged pair is not a duplicate" (issue 408): the menu entry is
     * the list's to offer, exactly as the mark is - a row with the mark but
     * nothing handed down to settle offers no way to, rather than a way that
     * does nothing.
     */
    it.each([
      { situation: 'flagged, and given something to settle', flagged: true, given: true, shown: true },
      { situation: 'flagged, but given nothing to settle', flagged: true, given: false, shown: false },
      { situation: 'not flagged, though given something to settle', flagged: false, given: true, shown: false },
    ])('offers "Not a duplicate" only when $situation', async ({ flagged, given, shown }) => {
      const user = userEvent.setup();
      aRow({
        mayBeADuplicate: flagged,
        ...(given ? { onSettleNotADuplicate: () => {} } : {}),
      });

      await user.click(screen.getByRole('button', { name: 'Item actions' }));

      expect(screen.queryByRole('menuitem', { name: 'Not a duplicate' }) !== null).toBe(shown);
    });

    it('settles by calling what the list handed down, not by sending anything itself', async () => {
      const user = userEvent.setup();
      const settle = vi.fn();
      const { mutate, send } = aRow({ mayBeADuplicate: true, onSettleNotADuplicate: settle });

      await choose(user, 'Not a duplicate');

      expect(settle).toHaveBeenCalledTimes(1);
      expect(mutate).not.toHaveBeenCalled();
      expect(send).not.toHaveBeenCalled();
    });
  });

  /**
   * "Propose where a captured note belongs, without filing it there" (issue
   * 298): the chip is only ever drawn from what the list resolved and handed
   * down, never worked out by the row itself - `ItemList.test.tsx` is where
   * that resolution is proved.
   */
  describe('a row offers the panel Cockpit proposed, and takes it in one click', () => {
    it('draws nothing when nothing was handed down', () => {
      aRow();

      expect(screen.queryByText(/^→/) !== null).toBe(false);
    });

    it('names what it does and to what, and holds where, why and how sure on hover and as its name', () => {
      aRow({ routingProposal: ON_A_PANEL, onAcceptRouting: () => {} });

      const hover = 'On Compliance questions (Day to day ▸ Compliance questions) - a compliance question (Claude is sure)';
      const chip = screen.getByRole('button', { name: hover });
      expect(chip).toHaveTextContent('On Compliance questions');
      expect(chip).toHaveAttribute('title', hover);
    });

    it.each([
      { kind: 'parent' as const, words: 'Child of Company X proposal' },
      { kind: 'merge' as const, words: 'Merge into Company X proposal' },
    ])('says $words for an Item, with the kind whole and the name cut', ({ kind, words }) => {
      aRow({
        routingProposal: { kind, target: 'Company X proposal', place: '', reason: 'about their proposal', sureness: 'likely' },
        onAcceptRouting: () => {},
      });

      const chip = screen.getByRole('button', { name: new RegExp(`^${words}`) });
      expect(chip).toHaveTextContent(words);
      expect(chip.querySelector('.shrink-0')?.textContent).toBe(`${words.slice(0, words.indexOf('Company')).trimEnd()}\u00a0`);
      expect(chip.querySelector('.truncate')?.textContent).toBe('Company X proposal');
    });

    it('takes the proposal with one click, and lets nothing else on the row hear it', async () => {
      const user = userEvent.setup();
      const onAcceptRouting = vi.fn();
      const onOpen = vi.fn();
      aRow({
        routingProposal: ON_A_PANEL,
        onAcceptRouting,
        onOpen,
      });

      await user.click(screen.getByRole('button', { name: /^On Compliance questions/ }));

      expect(onAcceptRouting).toHaveBeenCalledOnce();
      expect(onOpen).not.toHaveBeenCalled();
    });
  });

  /**
   * "Inbox filing suggestions: the row's chip, groups, Enter and File all only know a Panel" (issue 2040). The colour is a
   * look jsdom cannot see, so it is held by the chip's classes; the words and the click are what a person gets.
   */
  describe('the chip is coloured by how sure Claude is, says so on hover, and is taken like any other', () => {
    it.each([
      { sureness: 'sure' as const, said: 'sure', colour: 'text-cat-green' },
      { sureness: 'likely' as const, said: 'fairly sure', colour: 'text-cat-amber' },
      { sureness: 'maybe' as const, said: 'guessing', colour: 'text-cat-grey' },
    ])('$sureness is $colour', async ({ sureness, said, colour }) => {
      const user = userEvent.setup();
      const onAcceptRouting = vi.fn();
      aRow({ routingProposal: { ...ON_A_PANEL, sureness }, onAcceptRouting });

      const chip = screen.getByRole('button', { name: /^On Compliance questions/ });
      expect(chip.getAttribute('title')).toContain(`(Claude is ${said})`);
      expect(chip.className).toContain(colour);
      expect(chip.className).not.toContain('outline-dashed');

      await user.click(chip);
      expect(onAcceptRouting).toHaveBeenCalledOnce();
    });

    it('says only File under a group header, which names what the group is filed on, still coloured', () => {
      aRow({ routingProposal: { ...ON_A_PANEL, sureness: 'maybe' }, onAcceptRouting: () => {}, extra: { inProposalGroup: true } });

      const chip = screen.getByRole('button', { name: /^On Compliance questions/ });
      expect(chip).toHaveTextContent(/^File$/);
      expect(chip.className).toContain('text-cat-grey');
    });
  });

  describe('an alt-double-click takes the panel Cockpit proposed, and a plain double-click still opens the row', () => {
    const proposal = ON_A_PANEL;

    it('takes the proposal with alt held, and does not open the form', () => {
      const onAcceptRouting = vi.fn();
      const onOpen = vi.fn();
      aRow({ routingProposal: proposal, onAcceptRouting, onOpen });

      fireEvent.doubleClick(screen.getByRole('listitem'), { altKey: true });

      expect(onAcceptRouting).toHaveBeenCalledOnce();
      expect(onOpen).not.toHaveBeenCalled();
    });

    it('opens the form on a plain double-click, proposal or not', () => {
      const onAcceptRouting = vi.fn();
      const onOpen = vi.fn();
      aRow({ routingProposal: proposal, onAcceptRouting, onOpen });

      fireEvent.doubleClick(screen.getByRole('listitem'));

      expect(onOpen).toHaveBeenCalledOnce();
      expect(onAcceptRouting).not.toHaveBeenCalled();
    });

    it('takes nothing with alt held while a selection is held, which suspends single-row actions', () => {
      const onAcceptRouting = vi.fn();
      aRow({
        routingProposal: proposal,
        onAcceptRouting,
        onOpen: () => {},
        selecting: { picked: false, revealed: true, held: true, onPickAlone: () => {}, onPick: () => {}, onEndSelection: () => {} },
      });

      fireEvent.doubleClick(screen.getByRole('listitem'), { altKey: true });

      expect(onAcceptRouting).not.toHaveBeenCalled();
    });

    it('opens the form on an alt-double-click where nothing was proposed', () => {
      const onOpen = vi.fn();
      aRow({ onOpen });

      fireEvent.doubleClick(screen.getByRole('listitem'), { altKey: true });

      expect(onOpen).toHaveBeenCalledOnce();
    });

    it('takes nothing when the double-click was on a control of the row’s own', () => {
      const onAcceptRouting = vi.fn();
      aRow({ routingProposal: proposal, onAcceptRouting, onOpen: () => {} });

      fireEvent.doubleClick(screen.getByLabelText('Item actions'), { altKey: true });

      expect(onAcceptRouting).not.toHaveBeenCalled();
    });
  });

  describe('the menu groups its entries by kind, with a divider only between groups that have entries', () => {
    /** The open menu top to bottom: each entry's text, and a divider as '---'. */
    const menuTopToBottom = async () => {
      await screen.findAllByRole('menuitem');
      const menu = screen.getByRole('menu');
      return Array.from(menu.querySelectorAll('[role="menuitem"], [role="separator"]')).map((node) =>
        node.getAttribute('role') === 'separator' ? '---' : (node.textContent ?? ''),
      );
    };

    it('orders Open, Place ▸, Children ▸, Send to Claude…, Status ▸ and Dismiss, a divider between each group', async () => {
      const user = userEvent.setup();
      onAScreen(A_DESK);
      aRow({
        onOpen: () => {},
        onMoveTo: () => {},
        extra: { onSplit: () => {}, onAddTo: () => {}, onRemoveFromHere: () => {}, onSendToClaude: () => {} },
      });
      await user.click(screen.getByLabelText('Item actions'));

      expect(await menuTopToBottom()).toEqual([
        'Open',
        '---',
        expect.stringMatching(/^Place/),
        expect.stringMatching(/^Children/),
        '---',
        'Send to Claude…',
        '---',
        expect.stringMatching(/^Status/),
        expect.stringMatching(/^Colour/),
        '---',
        'Dismiss',
      ]);
    });

    it('holds Move to…, Also show on… and Remove from this panel in Place ▸, and Split… in Children ▸', async () => {
      const user = userEvent.setup();
      aRow({
        onOpen: () => {},
        onMoveTo: () => {},
        extra: { onSplit: () => {}, onAddTo: () => {}, onRemoveFromHere: () => {}, onTakeOffTheWhiteboard: () => {} },
      });
      await user.click(screen.getByLabelText('Item actions'));

      expect(await submenuEntries(user, 'Place')).toEqual(['Move to…', 'Also show on…', 'Remove from this panel', 'Remove from this panel']);
      await user.keyboard('{ArrowLeft}');
      expect(await submenuEntries(user, 'Children')).toEqual(['Split…']);
    });

    it.each([
      { situation: 'a row on a Filter panel, which has no panel to move from', row: { extra: { onSplit: () => {}, onAddTo: () => {} } }, place: ['Also show on…'] },
      { situation: 'a row with nothing to move, show or take off', row: { extra: { onSplit: () => {} } }, place: null },
    ])('draws Place ▸ only where one of its entries is shown: $situation', async ({ row, place }) => {
      const user = userEvent.setup();
      aRow({ onOpen: () => {}, ...row });
      await user.click(screen.getByLabelText('Item actions'));
      await screen.findAllByRole('menuitem');

      if (place === null) expect(screen.queryByRole('menuitem', { name: /^Place/ })).toBeNull();
      else expect(await submenuEntries(user, 'Place')).toEqual(place);
    });

    it('draws no Children ▸ where Split… is not offered', async () => {
      const user = userEvent.setup();
      aRow({ onOpen: () => {}, onMoveTo: () => {} });
      await user.click(screen.getByLabelText('Item actions'));
      await screen.findAllByRole('menuitem');

      expect(screen.queryByRole('menuitem', { name: /^Children/ })).toBeNull();
    });

    it('keeps an Inbox row’s menu flat: File… and Split…, with no Place ▸ or Children ▸', async () => {
      const user = userEvent.setup();
      aRow({ onOpen: () => {}, onMoveTo: () => {}, extra: { onSplit: () => {}, asksToFile: true, inInbox: true } });
      await user.click(screen.getByLabelText('Item actions'));

      const menu = await menuTopToBottom();

      expect(menu.slice(0, 4)).toEqual(['Open', '---', 'File…', 'Split…']);
      expect(menu.some((entry) => /^(Place|Children)/.test(entry))).toBe(false);
    });

    it('leaves the Claude group, and its divider, out where it offers nothing', async () => {
      const user = userEvent.setup();
      aRow({ onOpen: () => {}, onMoveTo: () => {} });
      await user.click(screen.getByLabelText('Item actions'));

      const menu = await menuTopToBottom();

      expect(menu).toEqual(['Open', '---', expect.stringMatching(/^Place/), '---', expect.stringMatching(/^Status/), expect.stringMatching(/^Colour/), '---', 'Dismiss']);
    });
    it('starts no menu and doubles no divider on a row with nothing to open or file', async () => {
      const user = userEvent.setup();
      aRow();
      await user.click(screen.getByLabelText('Item actions'));

      const menu = await menuTopToBottom();

      expect(menu[0]).not.toBe('---');
      expect(menu.join('|')).not.toContain('---|---');
    });

    it('keeps Dismiss last and red', async () => {
      const user = userEvent.setup();
      aRow({ onOpen: () => {} });
      await user.click(screen.getByLabelText('Item actions'));
      await screen.findAllByRole('menuitem');

      const entries = screen.getAllByRole('menuitem');
      const last = entries[entries.length - 1]!;

      expect(last).toHaveTextContent('Dismiss');
      expect(last.className).toContain('text-over');
    });

    it('puts Move to this workspace in Place ▸, above Move to…', async () => {
      const user = userEvent.setup();
      aRow({
        item: anItem({ workspaceDecided: false }),
        onMoveHere: () => {},
        onMoveTo: () => {},
        extra: { inInbox: true },
      });
      await user.click(screen.getByLabelText('Item actions'));
      await screen.findAllByRole('menuitem');

      expect(await submenuEntries(user, 'Place')).toEqual(['Move to this workspace', 'Move to…']);
    });

    it('puts Not a duplicate and Dismiss as duplicate in a group of their own, between Status and Dismiss', async () => {
      const user = userEvent.setup();
      aRow({ mayBeADuplicate: true, onSettleNotADuplicate: () => {} });
      await user.click(screen.getByLabelText('Item actions'));

      const menu = await menuTopToBottom();
      const at = menu.indexOf('Not a duplicate');

      expect(menu.slice(at - 3, at + 5)).toEqual([expect.stringMatching(/^Status/), expect.stringMatching(/^Colour/), '---', 'Not a duplicate', 'Dismiss as duplicate', '---', 'Dismiss']);
    });

    it('calls Add to… “Also show on…”, and opens the same picker', async () => {
      const user = userEvent.setup();
      const onAddTo = vi.fn();
      aRow({ extra: { onAddTo } });

      await user.click(screen.getByLabelText('Item actions'));
      await screen.findAllByRole('menuitem');
      expect((await submenuEntries(user, 'Place')).includes('Add to…')).toBe(false);
      await user.click(await screen.findByRole('menuitem', { name: 'Also show on…' }));

      expect(onAddTo).toHaveBeenCalledOnce();
    });
  });

  describe('a row with keyboard focus opens its form with Enter and its menu with the menu key', () => {
    const focused = () => {
      const row = screen.getByRole('listitem');
      row.tabIndex = -1;
      row.focus();
      return row;
    };

    it('opens the form on Enter, ending a selection held', async () => {
      const user = userEvent.setup();
      const onOpen = vi.fn();
      const onEndSelection = vi.fn();
      aRow({
        onOpen,
        selecting: { picked: false, revealed: true, held: true, onPickAlone: () => {}, onPick: () => {}, onEndSelection },
      });
      focused();

      await user.keyboard('{Enter}');

      expect(onOpen).toHaveBeenCalledOnce();
      expect(onEndSelection).toHaveBeenCalledOnce();
    });

    it('leaves Enter on the menu button to the menu', async () => {
      const user = userEvent.setup();
      const onOpen = vi.fn();
      aRow({ onOpen });
      screen.getByLabelText('Item actions').focus();

      await user.keyboard('{Enter}');

      expect(await screen.findAllByRole('menuitem')).not.toHaveLength(0);
      expect(onOpen).not.toHaveBeenCalled();
    });

    it.each([
      { situation: 'the menu key', keys: '{ContextMenu}' },
      { situation: 'Shift+F10', keys: '{Shift>}{F10}{/Shift}' },
    ])('offers the right-click menu on $situation, and Escape closes it', async ({ keys }) => {
      const user = userEvent.setup();
      aRow({ onOpen: () => {}, onMoveTo: () => {} });
      await user.click(screen.getByLabelText('Item actions'));
      const fromTheDots = (await screen.findAllByRole('menuitem')).map((entry) => entry.textContent);
      await user.keyboard('{Escape}');
      const row = focused();

      await user.keyboard(keys);

      expect((await screen.findAllByRole('menuitem')).map((entry) => entry.textContent)).toEqual(
        fromTheDots,
      );
      await user.keyboard('{Escape}');
      expect(screen.queryByRole('menuitem')).toBeNull();
      expect(row).toHaveFocus();
    });
  });

  describe('a right-click on a row opens the same menu as its three dots', () => {
    /** Every entry the open menu offers, in order. */
    const entriesOpen = async () =>
      (await screen.findAllByRole('menuitem')).map((entry) => entry.textContent);

    it('offers exactly what the three dots offer', async () => {
      const user = userEvent.setup();
      const options = { onOpen: () => {}, onMoveTo: () => {} };
      aRow(options);
      await user.click(screen.getByLabelText('Item actions'));
      const fromTheDots = await entriesOpen();
      await user.keyboard('{Escape}');

      fireEvent.contextMenu(screen.getByRole('listitem'));

      expect(await entriesOpen()).toEqual(fromTheDots);
      expect(fromTheDots.join('|')).toContain('Status');
    });

    it('does what a chosen entry says', async () => {
      const user = userEvent.setup();
      const onOpen = vi.fn();
      aRow({ onOpen });

      fireEvent.contextMenu(screen.getByRole('listitem'));
      await user.click(await screen.findByRole('menuitem', { name: 'Open' }));

      expect(onOpen).toHaveBeenCalledOnce();
    });

    // The dropdown's entries are drawn in a portal, which reaches the row's
    // handlers through the React tree rather than the DOM one.
    it('opens no second menu over the first when the right-click was on an entry of the open one', async () => {
      const user = userEvent.setup();
      aRow({ onOpen: () => {} });
      await user.click(screen.getByLabelText('Item actions'));
      const before = (await screen.findAllByRole('menu')).length;

      fireEvent.contextMenu(await screen.findByRole('menuitem', { name: /^Status/ }));

      expect(screen.getAllByRole('menu')).toHaveLength(before);
    });

    it('opens nothing while a selection is held, which suspends every row’s own menu', () => {
      aRow({
        selecting: { picked: false, revealed: true, held: true, onPickAlone: () => {}, onPick: () => {}, onEndSelection: () => {} },
      });

      fireEvent.contextMenu(screen.getByRole('listitem'));

      expect(screen.queryByRole('menuitem') === null).toBe(true);
    });

    it('closes when a selection starts while it is open', async () => {
      const held = { picked: false, revealed: true, held: true, onPickAlone: () => {}, onPick: () => {}, onEndSelection: () => {} };
      const { rerenderSelecting } = aRow({
        selecting: { ...held, revealed: false, held: false },
      });
      fireEvent.contextMenu(screen.getByRole('listitem'));
      await screen.findByRole('menuitem', { name: /^Status/ });

      rerenderSelecting(held);

      await waitFor(() => expect(screen.queryByRole('menuitem') === null).toBe(true));
    });

    // Radix starts its own long press on any touch, on whatever the row's own
    // handlers let through - a control on the row included. Real timers: Radix
    // reads `window.setTimeout`, which fake ones do not reach here.
    it.each([
      { where: 'the row', target: () => screen.getByRole('listitem') },
      { where: 'a control of its own', target: () => screen.getByRole('button', { name: /^On Compliance questions/ }) },
    ])('opens nothing on a long press by touch on ', async ({ target }) => {
      aRow({
        routingProposal: ON_A_PANEL,
        onAcceptRouting: () => {},
      });

      fireEvent.pointerDown(target(), { pointerType: 'touch', pointerId: 1 });
      await act(() => new Promise((resolve) => setTimeout(resolve, 800)));
      fireEvent.pointerUp(target(), { pointerType: 'touch', pointerId: 1 });

      expect(screen.queryByRole('menuitem') === null).toBe(true);
    });

    it('opens nothing after a touch, which has the three dots and spends a hold on picking the row', () => {
      aRow();
      fireEvent.pointerDown(screen.getByRole('listitem'), { pointerType: 'touch', pointerId: 1 });
      fireEvent.pointerUp(screen.getByRole('listitem'), { pointerType: 'touch', pointerId: 1 });

      fireEvent.contextMenu(screen.getByRole('listitem'));

      expect(screen.queryByRole('menuitem') === null).toBe(true);
    });
  });

  describe('a row spells out a label it had to cut, and stays quiet about one it drew whole', () => {

    it.each([
      { situation: 'a title wider than the row', scrollWidth: 340, clientWidth: 120, spelled: true },
      { situation: 'a title the row drew whole', scrollWidth: 96, clientWidth: 120, spelled: false },
    ])('$situation', async ({ scrollWidth, clientWidth, spelled }) => {
      const user = userEvent.setup();
      aRow();
      const label = screen.getByText('Make appointment with Novy');

      await hoverLabel(user, label, { scrollWidth, clientWidth });

      if (spelled) expect(label).toHaveAttribute('title', 'Make appointment with Novy');
      else expect(label).not.toHaveAttribute('title');
    });

    it('measures again on every arrival, because the panel it is in can be narrowed under it', async () => {
      const user = userEvent.setup();
      aRow();
      const label = screen.getByText('Make appointment with Novy');

      await hoverLabel(user, label, { scrollWidth: 340, clientWidth: 400 });
      expect(label).not.toHaveAttribute('title');

      // The same label, in a panel that has since been dragged narrow enough to
      // cut it. This way round rather than the other, because a row that had
      // simply forgotten its answer on the way out would also stop offering the
      // tooltip - only a second measurement can start offering one.
      await user.unhover(label);
      await hoverLabel(user, label, { scrollWidth: 340, clientWidth: 120 });
      expect(label).toHaveAttribute('title', 'Make appointment with Novy');
    });

    it('forgets what it measured when the pointer leaves, so no answer outlives the hover', async () => {
      const user = userEvent.setup();
      aRow();
      const label = screen.getByText('Make appointment with Novy');

      await hoverLabel(user, label, { scrollWidth: 340, clientWidth: 120 });
      expect(label).toHaveAttribute('title');

      await user.unhover(label);

      expect(label).not.toHaveAttribute('title');
    });

    it('spells out the title and leaves the next action to its own line', async () => {
      const user = userEvent.setup();
      aRow({ item: anItem({ title: 'Novy', nextAction: 'Ask Novy about part 11' }) });
      const label = screen.getByText('Novy');

      await hoverLabel(user, label, { scrollWidth: 340, clientWidth: 120 });

      expect(label).toHaveAttribute('title', 'Novy');
    });

    it('leaves the description mark out of what it spells out', async () => {
      const user = userEvent.setup();
      aRow({ item: anItem({ description: 'Tolerances' }) });
      const label = screen.getByText('Make appointment with Novy');

      await hoverLabel(user, label, { scrollWidth: 340, clientWidth: 120 });

      // The mark is a sibling of the label rather than part of it, so hovering
      // the label cannot pick it up - the tooltip is the title, not the title
      // and a pilcrow.
      expect(label).toHaveAttribute('title', 'Make appointment with Novy');
    });
  });

  /** "Let the item's form dock to the side of the screen instead of opening as a dialog", issue 481. */
  describe("a docked item's form follows the row that is clicked", () => {
    it('shows the row in the dock on a plain click', async () => {
      const user = userEvent.setup();
      const show = vi.fn();
      aRow({ dock: { openId: 'item-other', show } });

      await user.click(screen.getByRole('listitem'));

      expect(show).toHaveBeenCalledExactlyOnceWith('item-1');
    });

    it('marks the row the dock already shows, and does not ask for it again', async () => {
      const user = userEvent.setup();
      const show = vi.fn();
      aRow({ dock: { openId: 'item-1', show } });

      await user.click(screen.getByRole('listitem'));

      expect(screen.getByRole('listitem')).toHaveAttribute('aria-current', 'true');
      expect(show).not.toHaveBeenCalled();
    });

    it('opens nothing on a plain click where no form is docked open', async () => {
      const user = userEvent.setup();
      const onOpen = vi.fn();
      aRow({ onOpen });

      await user.click(screen.getByRole('listitem'));

      expect(onOpen).not.toHaveBeenCalled();
      expect(screen.getByRole('listitem')).not.toHaveAttribute('aria-current');
    });

    it('leaves a control of the row to itself', async () => {
      const user = userEvent.setup();
      const show = vi.fn();
      aRow({ dock: { openId: 'item-other', show } });

      await user.click(screen.getByLabelText('Item actions'));

      expect(show).not.toHaveBeenCalled();
    });

    it('still picks the row on a ctrl-click, rather than showing it', async () => {
      const user = userEvent.setup();
      const show = vi.fn();
      const onPick = vi.fn();
      aRow({
        dock: { openId: 'item-other', show },
        selecting: { picked: false, revealed: false, held: false, onPickAlone: () => {}, onPick, onEndSelection: () => {} },
      });

      await user.keyboard('{Control>}');
      await user.click(screen.getByRole('listitem'));
      await user.keyboard('{/Control}');

      expect(onPick).toHaveBeenCalledOnce();
      expect(show).not.toHaveBeenCalled();
    });

    // Alt is the row's own modifier for filing to a proposed panel on a
    // double-click; its first click must not tear down the form that is open.
    it('leaves the open form alone on an alt-click, the first half of an alt-double-click', async () => {
      const user = userEvent.setup();
      const show = vi.fn();
      aRow({ dock: { openId: 'item-other', show } });

      await user.keyboard('{Alt>}');
      await user.click(screen.getByRole('listitem'));
      await user.keyboard('{/Alt}');

      expect(show).not.toHaveBeenCalled();
    });

    it('shows the row in the dock on a plain click and also picks it alone, whatever was held', async () => {
      const user = userEvent.setup();
      const show = vi.fn();
      const onPickAlone = vi.fn();
      aRow({
        dock: { openId: 'item-other', show },
        selecting: { picked: false, revealed: true, held: true, onPickAlone, onPick: () => {}, onEndSelection: () => {} },
      });

      await user.click(screen.getByRole('listitem'));

      expect(show).toHaveBeenCalledExactlyOnceWith('item-1');
      expect(onPickAlone).toHaveBeenCalledOnce();
    });
  });

  describe('a row opens its own form, from a double-click and from its menu', () => {
    it('opens it on a double-click', async () => {
      const onOpen = vi.fn();
      aRow({ onOpen });

      fireEvent.doubleClick(screen.getByRole('listitem'));

      expect(onOpen).toHaveBeenCalledTimes(1);
    });

    it('opens it from the menu, which is the way a keyboard has', async () => {
      const user = userEvent.setup();
      const onOpen = vi.fn();
      aRow({ onOpen });

      await choose(user, 'Open');

      expect(onOpen).toHaveBeenCalledTimes(1);
    });

    // A double press on the menu control is easy to do by accident, and the
    // event bubbles to the row: without a check on what was hit, it opened the
    // menu and the form at once.
    it('leaves the form shut when the double-click was on a control of its own', async () => {
      const onOpen = vi.fn();
      aRow({ onOpen });

      fireEvent.doubleClick(screen.getByLabelText('Item actions'));

      expect(onOpen).not.toHaveBeenCalled();
    });

    // The menu's entries are drawn in a portal on the body, so a double press
    // on one reaches the row's handler from outside the row.
    it('leaves the form shut when the double-click was on an entry in the open menu', async () => {
      const user = userEvent.setup();
      const onOpen = vi.fn();
      aRow({ onOpen });

      await user.click(screen.getByLabelText('Item actions'));
      fireEvent.doubleClick(await screen.findByRole('menuitem', { name: /^Status/ }));

      expect(onOpen).not.toHaveBeenCalled();
    });

    it('offers nothing to open where there is nowhere to open it', async () => {
      const user = userEvent.setup();
      aRow();

      await user.click(screen.getByLabelText('Item actions'));

      expect(screen.queryByRole('menuitem', { name: 'Open' })).toBeNull();
    });
  });
});

describe('Triage', () => {
  /** "Mark an item In progress, and see since when" (issue 568). */
  describe('an item In progress wears a pill of its own, and one To do wears none', () => {
    it('wears an In progress pill once started', () => {
      aRow({ item: anItem({ startedAt: '2026-09-04T10:00:00.000Z' }) });

      expect(screen.getByText('In progress')).toBeInTheDocument();
    });

    it('wears no pill at all for an item still To do', () => {
      aRow({ item: anItem({ startedAt: null }) });

      expect(screen.queryByText('In progress')).toBeNull();
    });
  });

  /** "A card on a board says what its column does not: the pill leaves the status out" (issue 2167). */
  describe('a card on a board leaves the status out of its pill, and a list row keeps it', () => {
    const AT_RESEARCHING = '018f0000-0000-7000-8000-0000000000b1';
    const REJECTED = '018f0000-0000-7000-8000-0000000000b2';
    const researching = anItem({ startedAt: '2026-12-03T10:00:00.000Z', stageId: AT_RESEARCHING });
    const inProgress = anItem({ startedAt: '2026-12-03T10:00:00.000Z' });
    const rejected = anItem({ startedAt: '2026-11-03T10:00:00.000Z', completedAt: '2026-11-21T10:00:00.000Z', endingId: REJECTED });
    const named = {
      stages: { choices: [], named: 'Researching' },
      endings: { choices: [], named: 'Rejected' },
    };
    // The day as the device's region writes it (*3 Dec*, *Dec 3*), which `dateFormat.ts` owns.
    const DAY = '(\\d{1,2} \\S+|\\S+ \\d{1,2})( \\d{4})?';

    const situations = [
      { situation: 'In progress at a stage', item: researching, card: null, row: /^Researching$/ },
      { situation: 'In progress with no stage', item: inProgress, card: null, row: /^In progress$/ },
      { situation: 'closed, under its ending’s row in Closed', item: rejected, under: true, card: new RegExp(`^${DAY}$`), row: new RegExp(`^Rejected · ${DAY}$`) },
      // A plain Done column names no ending, so the card still says how it ended.
      { situation: 'closed with an ending, in a plain Done column', item: rejected, card: new RegExp(`^Rejected · ${DAY}$`), row: new RegExp(`^Rejected · ${DAY}$`) },
      { situation: 'To do', item: anItem({ startedAt: null }), card: null, row: null },
    ];
    /** The status pills the row draws, whatever else is on its source line. */
    const pills = () => [...document.querySelectorAll('[data-status-pill]')].map((pill) => pill.textContent);

    it.each(situations)('as a card: $situation', ({ item, card, under }) => {
      aRow({ item, extra: { ...named, card: true, underEndingHeading: under === true } });

      expect(pills()).toEqual(card ? [expect.stringMatching(card)] : []);
    });

    it.each(situations)('as a list row: $situation', ({ item, row }) => {
      aRow({ item, extra: named });

      expect(pills()).toEqual(row ? [expect.stringMatching(row)] : []);
    });
  });

  /** "Board view: an Item's step in a process can't be recorded" (issue 1895). */
  describe('Status menus and the row show the stage', () => {
    const INTERVIEW = '018f0000-0000-7000-8000-0000000000a2';
    const JOBS = {
      choices: [{ panel: null, stages: [{ id: '018f0000-0000-7000-8000-0000000000a1', name: 'Screening' }, { id: INTERVIEW, name: 'Interview' }] }],
      named: null,
    };
    const inInterview = anItem({ startedAt: '2026-11-03T10:00:00.000Z', stageId: INTERVIEW });

    it('the row of an Item in a stage names the stage on its pill, and no date', () => {
      aRow({ item: inInterview, extra: { stages: { ...JOBS, named: 'Interview' } } });

      expect(screen.getByText('Interview')).toBeInTheDocument();
      expect(screen.queryByText('In progress')).toBeNull();
      expect(screen.queryByText(/since/)).toBeNull();
    });

    it('Status offers To do, the stages in order and Done in place of In progress, and reads and ticks the stage it is in', async () => {
      const user = userEvent.setup();
      aRow({ item: inInterview, extra: { stages: { ...JOBS, named: 'Interview' }, statusName: 'Interview' } });

      await user.click(screen.getByRole('button', { name: 'Item actions' }));
      const status = await screen.findByRole('menuitem', { name: /^Status/ });
      expect(status).toHaveTextContent('Interview');
      status.focus();
      await user.keyboard('{ArrowRight}');

      expect((await screen.findAllByRole('menuitemradio')).map((entry) => entry.textContent?.replace('✓', ''))).toEqual([
        'To do',
        'Screening',
        'Interview',
        'Done',
      ]);
      expect(screen.getByRole('menuitemradio', { name: 'Interview' })).toBeChecked();
    });

    it('a waiting Item in a stage wears the stage and the wait together, and its Status offers the stages, then the wait entries below them', async () => {
      const user = userEvent.setup();
      aRow({ item: { ...inInterview, waitingSince: '2026-11-10T10:00:00.000Z' }, extra: { stages: { ...JOBS, named: 'Interview' } } });

      expect(screen.getByText('Interview')).toBeInTheDocument();
      expect(screen.getByText(/^Waiting since /)).toBeInTheDocument();
      await user.click(screen.getByRole('button', { name: 'Item actions' }));
      (await screen.findByRole('menuitem', { name: /^Status/ })).focus();
      await user.keyboard('{ArrowRight}');
      expect(await screen.findByRole('menuitemradio', { name: 'Interview' })).toBeChecked();
      expect(within(screen.getAllByRole('menu').at(-1)!).queryAllByRole('menuitem').map((entry) => entry.textContent)).toEqual(['Wait again…', 'Stop waiting']);
    });

    it('choosing a stage starts the Item at it', async () => {
      const user = userEvent.setup();
      const { mutate } = aRow({ extra: { stages: JOBS } });

      await user.click(screen.getByRole('button', { name: 'Item actions' }));
      (await screen.findByRole('menuitem', { name: /^Status/ })).focus();
      await user.keyboard('{ArrowRight}');
      await user.click(await screen.findByRole('menuitemradio', { name: 'Interview' }));

      expect(mutate).toHaveBeenCalledTimes(1);
      expect(mutate.mock.calls[0]![0]).toMatchObject({ name: 'set_started', payload: { itemId: 'item-1', started: true, stageId: INTERVIEW } });
    });

    it('two lists each sit under their Panel’s name', async () => {
      const user = userEvent.setup();
      aRow({
        extra: {
          stages: {
            choices: [
              { panel: 'Job search', stages: [{ id: INTERVIEW, name: 'Interview' }] },
              { panel: 'Writing', stages: [{ id: '018f0000-0000-7000-8000-0000000000b1', name: 'Drafting' }] },
            ],
            named: null,
          },
        },
      });

      await user.click(screen.getByRole('button', { name: 'Item actions' }));
      (await screen.findByRole('menuitem', { name: /^Status/ })).focus();
      await user.keyboard('{ArrowRight}');
      const menu = (await screen.findByRole('menuitemradio', { name: 'Interview' })).parentElement!;

      expect(menu).toHaveTextContent('Job searchInterviewWritingDrafting');
    });

    it('plain In progress, offered where it has no stages, starts the Item at none', async () => {
      const user = userEvent.setup();
      const { mutate } = aRow();

      await chooseStatus(user, 'In progress');

      expect(mutate.mock.calls[0]![0].payload).toMatchObject({ started: true, stageId: null });
    });

    it('an Item at a stage its Panels no longer offer reads the stage, ticks In progress, and choosing it changes nothing', async () => {
      const user = userEvent.setup();
      const { mutate } = aRow({ item: inInterview, extra: { stages: { choices: [], named: 'Interview' }, statusName: 'Interview' } });

      await user.click(screen.getByRole('button', { name: 'Item actions' }));
      const status = await screen.findByRole('menuitem', { name: /^Status/ });
      expect(status).toHaveTextContent('Interview');
      status.focus();
      await user.keyboard('{ArrowRight}');
      const inProgress = await screen.findByRole('menuitemradio', { name: 'In progress' });
      expect(inProgress).toBeChecked();
      await user.click(inProgress);

      expect(mutate).not.toHaveBeenCalled();
    });

    // "Item status: a closed Item's ending shows nowhere but a hidden All items column" (issue 2135).
    it('the row menu’s Status names the ending of an Item closed as Cancelled', async () => {
      const user = userEvent.setup();
      aRow({ item: anItem({ completedAt: '2026-11-04T10:00:00.000Z', endingId: 'cancelled' }), extra: { statusName: 'Cancelled' } });

      await user.click(screen.getByRole('button', { name: 'Item actions' }));

      expect(await screen.findByRole('menuitem', { name: /^Status/ })).toHaveTextContent('Cancelled');
    });
  });

  /** "Endings: closing an Item records nothing about how it ended" (issue 1956). */
  describe('marking an Item done asks how it ended only where its Panels offer a choice of endings', () => {
    const REJECTED = '018f0000-0000-7000-8000-0000000000e1';
    const WITHDREW = '018f0000-0000-7000-8000-0000000000e2';
    const OFFERED = {
      choices: [{ panel: null, stages: [{ id: REJECTED, name: 'Rejected' }, { id: WITHDREW, name: 'Withdrew' }] }],
      named: null,
    };
    const INTERVIEW_STAGE = { choices: [], named: 'Interviewing' };
    const interviewing = anItem({ startedAt: '2026-11-03T10:00:00.000Z', stageId: '018f0000-0000-7000-8000-0000000000a2' });

    const ONE_ENDING = { choices: [{ panel: null, stages: [{ id: REJECTED, name: 'Rejected' }] }], named: null };

    // "Item status: let endings replace Done in Status and the close question" (issue 2138).
    it('the ✓ asks only where there are several endings, listing them and no Just done, and sends nothing until one is chosen', async () => {
      const user = userEvent.setup();
      const { mutate } = aRow({ item: interviewing, extra: { endings: OFFERED, stages: INTERVIEW_STAGE } });

      await user.click(screen.getByRole('button', { name: 'Mark done' }));

      const question = await screen.findByRole('dialog', { name: 'How did it end?' });
      expect(within(question).getAllByRole('button').map((button) => button.textContent)).toEqual(['Rejected', 'Withdrew']);
      expect(question).toHaveTextContent('Make appointment with Novy · from Interviewing');
      expect(mutate).not.toHaveBeenCalled();
    });

    it('the ✓ closes with the one ending there is, asking nothing', async () => {
      const user = userEvent.setup();
      const { mutate } = aRow({ extra: { endings: ONE_ENDING } });

      await user.click(screen.getByRole('button', { name: 'Mark done' }));

      expect(screen.queryByRole('dialog', { name: 'How did it end?' })).toBeNull();
      expect(mutate).toHaveBeenCalledTimes(1);
      expect(mutate.mock.calls[0]![0]).toMatchObject({ name: 'set_done', payload: { itemId: 'item-1', done: true, endingId: REJECTED } });
    });

    it('choosing an ending closes it with that ending', async () => {
      const user = userEvent.setup();
      const { mutate } = aRow({ extra: { endings: OFFERED } });

      await user.click(screen.getByRole('button', { name: 'Mark done' }));
      await user.click(await screen.findByRole('button', { name: 'Rejected' }));

      expect(mutate).toHaveBeenCalledTimes(1);
      expect(mutate.mock.calls[0]![0]).toMatchObject({ name: 'set_done', payload: { itemId: 'item-1', done: true, endingId: REJECTED } });
      expect(screen.queryByRole('dialog', { name: 'How did it end?' })).toBeNull();
    });

    it.each([
      { situation: 'Escape', leave: async (user: ReturnType<typeof userEvent.setup>) => user.keyboard('{Escape}') },
      { situation: 'a press outside it', leave: async (user: ReturnType<typeof userEvent.setup>) => user.click(document.body) },
    ])('$situation closes the question, sends nothing and leaves the Item open', async ({ leave }) => {
      const user = userEvent.setup();
      const { mutate, send } = aRow({ extra: { endings: OFFERED } });

      await user.click(screen.getByRole('button', { name: 'Mark done' }));
      await screen.findByRole('dialog', { name: 'How did it end?' });
      await leave(user);

      await waitFor(() => expect(screen.queryByRole('dialog', { name: 'How did it end?' })).toBeNull());
      expect(mutate).not.toHaveBeenCalled();
      expect(send).not.toHaveBeenCalled();
      expect(screen.getByRole('button', { name: 'Mark done' })).toBeInTheDocument();
    });

    it('a row on Panels without endings is Done at once, as before', async () => {
      const user = userEvent.setup();
      const { mutate } = aRow();

      await user.click(screen.getByRole('button', { name: 'Mark done' }));

      expect(screen.queryByRole('dialog', { name: 'How did it end?' })).toBeNull();
      expect(mutate).toHaveBeenCalledTimes(1);
    });

    it('Status lists the endings in place of Done, and choosing one asks nothing', async () => {
      const user = userEvent.setup();
      const { mutate } = aRow({ extra: { endings: OFFERED } });

      await user.click(screen.getByRole('button', { name: 'Item actions' }));
      (await screen.findByRole('menuitem', { name: /^Status/ })).focus();
      await user.keyboard('{ArrowRight}');
      expect((await screen.findAllByRole('menuitemradio')).map((entry) => entry.textContent?.replace('✓', ''))).toEqual([
        'To do',
        'In progress',
        'Rejected',
        'Withdrew',
      ]);
      await user.click(screen.getByRole('menuitemradio', { name: 'Withdrew' }));

      expect(screen.queryByRole('dialog', { name: 'How did it end?' })).toBeNull();
      expect(mutate.mock.calls[0]![0]).toMatchObject({ name: 'set_done', payload: { done: true, endingId: WITHDREW } });
    });

    it.each([
      { situation: 'closed with no stage', stageId: null },
      { situation: 'closed before closing cleared the stage, one still stored', stageId: 'stage-1' },
    ])('a closed Item’s pill names the ending and the day, and no stage: $situation', ({ stageId }) => {
      aRow({
        item: anItem({ startedAt: '2026-11-03T10:00:00.000Z', stageId, completedAt: '2026-11-21T10:00:00.000Z', endingId: REJECTED }),
        extra: { endings: { ...OFFERED, named: 'Rejected' }, stages: INTERVIEW_STAGE },
      });

      expect(screen.getByText(/^Rejected · \S+ \S+( \S+)?$/)).toBeInTheDocument();
      expect(screen.queryByText(/from Interviewing/)).toBeNull();
    });

    it('Undo straight after closing from a stage sends one reopen carrying that stage', async () => {
      const user = userEvent.setup();
      const { send } = aRow({ item: interviewing, extra: { stages: INTERVIEW_STAGE } });

      await user.click(screen.getByRole('button', { name: 'Mark done' }));
      await user.click(screen.getByRole('button', { name: 'Undo' }));

      expect(send).toHaveBeenCalledTimes(1);
      expect(send).toHaveBeenCalledWith(
        expect.objectContaining({ name: 'set_done', payload: expect.objectContaining({ itemId: 'item-1', done: false, stageId: '018f0000-0000-7000-8000-0000000000a2' }) }),
      );
    });

    it('Undo of a close from no stage carries none', async () => {
      const user = userEvent.setup();
      const { send } = aRow();

      await user.click(screen.getByRole('button', { name: 'Mark done' }));
      await user.click(screen.getByRole('button', { name: 'Undo' }));

      expect(send).toHaveBeenCalledWith(expect.objectContaining({ name: 'set_done', payload: expect.not.objectContaining({ stageId: expect.anything() }) }));
    });

    it('a closed Item with no ending wears no pill', () => {
      aRow({ item: anItem({ completedAt: '2026-11-21T10:00:00.000Z' }), extra: { endings: OFFERED } });

      expect(screen.queryByText(/ · /)).toBeNull();
    });

    it('Status on a closed Item ticks its ending, and another ending changes only that', async () => {
      const user = userEvent.setup();
      const { mutate, send } = aRow({
        item: anItem({ completedAt: '2026-11-21T10:00:00.000Z', endingId: REJECTED }),
        extra: { endings: { ...OFFERED, named: 'Rejected' } },
      });

      await user.click(screen.getByRole('button', { name: 'Item actions' }));
      (await screen.findByRole('menuitem', { name: /^Status/ })).focus();
      await user.keyboard('{ArrowRight}');
      expect(await screen.findByRole('menuitemradio', { name: 'Rejected' })).toBeChecked();
      expect(screen.queryByRole('menuitemradio', { name: 'Done' })).toBeNull();
      await user.click(screen.getByRole('menuitemradio', { name: 'Withdrew' }));

      // Sent, not reopened first: the server changes only the ending of a finished Item.
      expect(mutate).not.toHaveBeenCalled();
      expect(send).toHaveBeenCalledTimes(1);
      expect(send).toHaveBeenCalledWith(expect.objectContaining({ name: 'set_done', payload: expect.objectContaining({ done: true, endingId: WITHDREW }) }));
    });

    it('an Item closed plain on a list with endings reads Done, ticks none of them, and choosing one gives it that ending with the finish kept', async () => {
      const user = userEvent.setup();
      const { mutate, send } = aRow({
        item: anItem({ completedAt: '2026-11-21T10:00:00.000Z', endingId: null }),
        extra: { endings: OFFERED, statusName: 'Done' },
      });

      await user.click(screen.getByRole('button', { name: 'Item actions' }));
      expect(await screen.findByRole('menuitem', { name: /^Status/ })).toHaveTextContent('Done');
      (await screen.findByRole('menuitem', { name: /^Status/ })).focus();
      await user.keyboard('{ArrowRight}');
      const ticked = (await screen.findAllByRole('menuitemradio')).filter((entry) => entry.getAttribute('aria-checked') === 'true');
      expect(ticked).toEqual([]);
      await user.click(screen.getByRole('menuitemradio', { name: 'Rejected' }));

      // Sent, not reopened first: the server changes only the ending of a finished Item, so its finish time stays.
      expect(mutate).not.toHaveBeenCalled();
      expect(send).toHaveBeenCalledTimes(1);
      expect(send).toHaveBeenCalledWith(expect.objectContaining({ name: 'set_done', payload: expect.objectContaining({ done: true, endingId: REJECTED }) }));
    });
  });

  /**
   * "Show and edit an item's priority" (issue 433): the level is not echoed
   * in words anywhere else on the row, unlike the type name above, so the
   * mark carries its own title/aria-label rather than being decorative.
   */
  describe('a row shows its priority', () => {
    it.each([
      { situation: 'high priority', priority: 'high' as const, named: 'High priority' },
      { situation: 'normal priority', priority: 'normal' as const, named: 'Normal priority' },
      { situation: 'low priority', priority: 'low' as const, named: 'Low priority' },
    ])('draws a named mark for $situation', ({ priority, named }) => {
      aRow({ item: anItem({ priority }) });

      expect(screen.getByLabelText(named)).toBeInTheDocument();
      expect(screen.getByTitle(named)).toBeInTheDocument();
    });

    it.each([
      { priority: 'high' as const, ink: 'text-priority-high' },
      { priority: 'normal' as const, ink: 'text-priority-normal' },
      { priority: 'low' as const, ink: 'text-priority-low' },
    ])('draws the $priority flag in its own colour', ({ priority, ink }) => {
      aRow({ item: anItem({ priority }) });

      expect(screen.getByRole('img', { name: /priority$/ })).toHaveClass(ink);
    });

    // Nothing is drawn for none, but the slot stays so every title starts at the same place.
    it('draws no flag for an item with no priority, and keeps its place so titles line up', () => {
      const { container } = render(<ItemRow item={anItem({ priority: null })} workspaceId="ws-work" />);

      expect(container.querySelector('li svg[role="img"]')).toBeNull();
      expect(container.querySelector('li span[aria-hidden="true"][class~="w-3.5"]')).not.toBeNull();
    });

    it('draws no named mark for an item with no priority', () => {
      aRow({ item: anItem({ priority: null }) });

      expect(screen.queryByLabelText('High priority')).toBeNull();
      expect(screen.queryByLabelText('Normal priority')).toBeNull();
      expect(screen.queryByLabelText('Low priority')).toBeNull();
    });

    // A level this build does not recognise - reachable from a tab left open
    // across a deploy that adds one, since a value read out of the cache is
    // never re-validated the way a fresh fetch is. Skipped rather than
    // crashing the row, the same as an item type nobody can resolve.
    it('draws no mark, rather than crashing, for a priority this build does not recognise', () => {
      expect(() =>
        aRow({ item: anItem({ priority: 'urgent' as unknown as Item['priority'] }) }),
      ).not.toThrow();

      expect(screen.getByText('Make appointment with Novy')).toBeInTheDocument();
    });
  });
});

describe('Triage', () => {
  /**
   * One coloured word at the row's right end for how near the due date is, and
   * nothing else about the row changing. The ladder itself is proved without a
   * clock in `dueDate.test.ts`; what is asked here is that the row reads it,
   * draws it at the end of the row on a desk and on a phone, and stays plain -
   * `Date.now()` is what the test replaces.
   */
  describe('an action’s row says how near its due date is in one word at its right end, and is otherwise left plain', () => {
    afterEach(() => {
      vi.useRealTimers();
      vi.unstubAllGlobals();
    });

    const today = (iso: string) => {
      vi.useFakeTimers();
      vi.setSystemTime(new Date(`${iso}T12:00:00`));
    };

    it('says nothing for an item with no due date', () => {
      aRow({ item: anItem({ dueDate: null }) });

      expect(document.querySelector('[data-due]')).toBeNull();
    });

    it.each([
      { situation: 'more than a week off', dueDate: '2026-09-30', says: /30.*Sep|Sep.*30/, ink: 'text-ink-faint' },
      { situation: 'five days off', dueDate: '2026-09-22', says: 'In 5 days', ink: 'text-due-ink' },
      { situation: 'tomorrow', dueDate: '2026-09-18', says: 'Tomorrow', ink: 'text-due-ink' },
      { situation: 'today', dueDate: '2026-09-17', says: 'Today', ink: 'text-due-ink' },
      { situation: 'yesterday', dueDate: '2026-09-16', says: 'Yesterday', ink: 'text-over-deep-ink' },
      { situation: 'two days ago', dueDate: '2026-09-15', says: '2 days late', ink: 'text-over-deep-ink' },
    ])('says "$says" in $ink for a deadline $situation', ({ dueDate, says, ink }) => {
      today('2026-09-17');
      aRow({ item: anItem({ dueDate }) });

      const word = screen.getByText(says);
      expect(word).toHaveClass(ink);
      expect(word).toHaveAttribute('data-due');
      // The date itself is the hover.
      expect(word.getAttribute('title')).toMatch(/^Due .*2026/);
    });

    it.each([
      { situation: 'on a desk', width: A_DESK },
      { situation: 'on a phone', width: A_PHONE },
    ])('draws the word once, after the title and its lines, $situation', ({ width }) => {
      today('2026-09-17');
      onAScreen(width);
      aRow({ item: anItem({ dueDate: '2026-09-15' }) });

      const word = screen.getByText('2 days late');
      expect(screen.queryAllByText(/days late/)).toHaveLength(1);
      const title = screen.getByText('Make appointment with Novy');
      expect(title.compareDocumentPosition(word) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
      expect(word.parentElement).toBe(title.closest('li')?.firstElementChild);
    });

    it('draws none for a finished item, which has nothing left to be late for', () => {
      today('2026-09-17');
      aRow({ item: anItem({ dueDate: '2026-09-15', completedAt: '2026-09-16T10:00:00.000Z' }) });

      expect(document.querySelector('[data-due]')).toBeNull();
    });

    // How overdue an item is used to fill its whole row, and the row is the same whatever the date says.
    it('leaves the row itself plain, overdue included', () => {
      today('2026-09-17');
      aRow({ item: anItem({ dueDate: '2026-09-10' }) });

      const row = screen.getByRole('listitem');
      expect(row.className).not.toContain('bg-over');
      expect(row.className).not.toContain('text-white');
      expect(row.getAttribute('style')).toBeNull();
    });

    it('still lets a picked row read as picked, whatever its deadline', () => {
      today('2026-09-17');
      aRow({
        item: anItem({ dueDate: '2026-09-10' }),
        selecting: { picked: true, revealed: true, held: true, onPickAlone: () => {}, onPick: vi.fn(), onEndSelection: vi.fn() },
      });

      expect(screen.getByRole('listitem')).toHaveClass('row-picked');
    });
  });

  /**
   * "Waiting for reply: the wait is set and ended from the Status menu though it
   * is not a status" (issue 1953): the pill is the wait's control, on the title
   * line at a desk and under the title on a phone.
   */
  describe('the Waiting since pill opens Wait again… and Stop waiting', () => {
    const waitingItem = () => anItem({ waitingSince: '2026-09-14T09:00:00.000Z', dueDate: '2026-09-19' });

    it.each([
      { situation: 'on the title line at a desk', width: A_DESK },
      { situation: 'under the title on a phone', width: A_PHONE },
    ])('$situation, Stop waiting ends the wait, sending the reply delay and the device’s zone', async ({ width }) => {
      const user = userEvent.setup();
      onAScreen(width);
      const { send } = aRow({ item: waitingItem(), replyDays: 3 });

      await user.click(screen.getByRole('button', { name: /^Waiting since/ }));
      expect((await screen.findAllByRole('menuitem')).map((entry) => entry.textContent)).toEqual(['Wait again…', 'Stop waiting']);
      await user.click(screen.getByRole('menuitem', { name: 'Stop waiting' }));

      expect(send).toHaveBeenCalledTimes(1);
      expect(send).toHaveBeenCalledWith({
        name: 'stop_waiting',
        payload: expect.objectContaining({ itemId: 'item-1', workspaceId: 'ws-work', replyDays: 3, timeZone: expect.any(String) }),
      });
    });

    it('Stop waiting sends the reply delay just chosen in Settings, before it is read back', async () => {
      const user = userEvent.setup();
      const drawn = vi.spyOn(changes, 'drawnOver').mockImplementation((held) => ({ ...held, replyDays: 5 }));
      onTestFinished(() => drawn.mockRestore());
      const { send } = aRow({ item: waitingItem(), replyDays: 1 });

      await user.click(screen.getByRole('button', { name: /^Waiting since/ }));
      await user.click(await screen.findByRole('menuitem', { name: 'Stop waiting' }));

      expect(send).toHaveBeenCalledWith({ name: 'stop_waiting', payload: expect.objectContaining({ replyDays: 5 }) });
    });

    it('the pill is unavailable while a selection is held', () => {
      aRow({
        item: waitingItem(),
        selecting: { picked: false, revealed: true, held: true, onPickAlone: vi.fn(), onPick: vi.fn(), onEndSelection: vi.fn() },
      });

      expect(screen.getByRole('button', { name: /^Waiting since/ })).toBeDisabled();
    });

    it('Wait again… from the pill leaves the row’s menus returning the focus to their own control', async () => {
      const user = userEvent.setup();
      aRow({ item: waitingItem() });

      await user.click(screen.getByRole('button', { name: /^Waiting since/ }));
      await user.click(await screen.findByRole('menuitem', { name: 'Wait again…' }));
      await screen.findByLabelText('Days to wait');
      await user.keyboard('{Escape}');
      await user.click(screen.getByRole('button', { name: 'Item actions' }));
      await openSubmenu(user, /^Status/, 'Wait again…');
      await user.keyboard('{Escape}');

      await waitFor(() => expect(screen.getByRole('button', { name: 'Item actions' })).toHaveFocus());
    });

    it('Wait again… asks the existing question, and a choice waits again', async () => {
      const user = userEvent.setup();
      const { send } = aRow({ item: waitingItem() });

      await user.click(screen.getByRole('button', { name: /^Waiting since/ }));
      await user.click(await screen.findByRole('menuitem', { name: 'Wait again…' }));
      await user.click(await screen.findByRole('button', { name: '7 days' }));

      expect(send).toHaveBeenCalledWith({ name: 'wait_for_reply', payload: expect.objectContaining({ itemId: 'item-1', days: 7 }) });
    });
  });

  /**
   * "Set an Item Waiting for reply, and wait again after chasing" (issue 1463):
   * which line carries *Waiting since* is the same branch on the screen's width
   * as the deadline pill's, and the pill is worn only while the Item waits.
   */
  describe('a waiting row wears Waiting since as text on its source line, on a desk and on a phone, and its due word stays at the row’s end', () => {
    afterEach(() => {
      vi.useRealTimers();
      vi.unstubAllGlobals();
    });

    it.each([
      { situation: 'at a desk', width: A_DESK },
      { situation: 'on a phone', width: A_PHONE },
    ])('$situation', ({ width }) => {
      vi.useFakeTimers();
      vi.setSystemTime(new Date('2026-09-17T12:00:00'));
      onAScreen(width);
      aRow({ item: anItem({ source: 'mcp', sender: 'Claude', waitingSince: '2026-09-14T09:00:00.000Z', dueDate: '2026-09-19' }) });

      const meta = screen.getByText('Claude').parentElement as HTMLElement;
      expect(within(meta).getByText(/^Waiting since .*14/)).toBeInTheDocument();
      expect(within(meta).queryByText(/^In 2 days/)).toBeNull();
      expect(screen.getByText('In 2 days')).toHaveAttribute('data-due');
    });

    it.each([
      { situation: 'To do', over: {} },
      { situation: 'In progress', over: { startedAt: '2026-09-14T09:00:00.000Z' } },
    ])('a row $situation wears none', ({ over }) => {
      aRow({ item: anItem(over) });

      expect(screen.queryByText(/^Waiting since/)).toBeNull();
    });
  });
});

/**
 * "Item Next action: rows show it only in place of the title" (issue 1790):
 * F1, a rendering branch of the row with nothing behind it. Its layout is the
 * design canvas's artboard "C - Its own line under the title".
 */
describe('Item editing', () => {
  describe('a row shows its Next action on a line of its own under the title, and a row without one looks as before', () => {
    afterEach(() => {
      vi.unstubAllGlobals();
    });

    const lines = () => {
      const title = screen.getByText('Make appointment with Novy').parentElement as HTMLElement;
      return { title, next: screen.queryByText('Next:')?.parentElement ?? null, meta: screen.getByText('Claude').parentElement as HTMLElement };
    };

    it.each([
      { situation: 'at a desk', width: A_DESK },
      { situation: 'on a phone', width: A_PHONE },
    ])('puts it between the title line and the source line $situation', ({ width }) => {
      onAScreen(width);
      aRow({ item: anItem({ source: 'mcp', sender: 'Claude', nextAction: 'Confirm 4 Feb to Steven' }) });

      const { title, next, meta } = lines();

      expect(next).toHaveTextContent('Next: Confirm 4 Feb to Steven');
      expect(title.nextElementSibling).toBe(next);
      expect(next!.nextElementSibling).toBe(meta);
    });

    it.each([
      { situation: 'none at a desk', width: A_DESK, nextAction: null },
      { situation: 'none on a phone', width: A_PHONE, nextAction: null },
      { situation: 'only spaces', width: A_DESK, nextAction: '   ' },
    ])('draws no line for $situation', ({ width, nextAction }) => {
      onAScreen(width);
      aRow({ item: anItem({ source: 'mcp', sender: 'Claude', nextAction }) });

      const { title, next, meta } = lines();

      expect(next).toBeNull();
      expect(screen.queryByText('Next:')).toBeNull();
      expect(title.nextElementSibling).toBe(meta);
    });

    it('keeps the Next action out of the title the row names the Item by', () => {
      aRow({ item: anItem({ nextAction: 'Confirm 4 Feb to Steven' }) });

      expect(screen.getByText('Make appointment with Novy')).toHaveTextContent(/^Make appointment with Novy$/);
    });

    it.each([
      { situation: 'cut off', scrollWidth: 340, clientWidth: 120, spelled: true },
      { situation: 'drawn whole', scrollWidth: 120, clientWidth: 400, spelled: false },
    ])('hovered $situation, the line spells it out only when it is cut off', async ({ scrollWidth, clientWidth, spelled }) => {
      const user = userEvent.setup();
      aRow({ item: anItem({ nextAction: 'Confirm 4 Feb to Steven' }) });
      const line = screen.getByText('Next:').parentElement as HTMLElement;

      await hoverLabel(user, line, { scrollWidth, clientWidth });

      if (spelled) expect(line).toHaveAttribute('title', 'Next: Confirm 4 Feb to Steven');
      else expect(line).not.toHaveAttribute('title');
    });
  });
});

describe('Triage', () => {
  /**
   * "Set an Item Waiting for reply, and wait again after chasing" (issue 1463):
   * F1, the entries the row offers and what a choice in the question asks for.
   * What a wait does to the Item is L2 (`waiting-for-reply.test.ts`); that the
   * row is drawn at once and goes back when refused is
   * `ChangesAtOnce.test.tsx`.
   */
  describe('a row asks how long to wait for a reply from Wait for reply…, Wait again… and Status ▸ Wait for reply…', () => {
    it.each([
      { situation: 'a To do row offers Wait for reply…', over: {}, entry: 'Wait for reply…', status: 'To do' },
      {
        situation: 'a waiting row offers Wait again…',
        over: { waitingSince: '2026-08-12T10:00:00.000Z' },
        entry: 'Wait again…',
        status: 'To do',
      },
    ])('$situation', async ({ over, entry, status }) => {
      const user = userEvent.setup();
      aRow({ item: anItem(over) });

      await user.click(screen.getByRole('button', { name: 'Item actions' }));

      expect(await screen.findByRole('menuitem', { name: /^Status/ })).toHaveTextContent(status);
      expect(screen.queryByRole('menuitem', { name: entry })).toBeNull();
      await openSubmenu(user, /^Status/, entry);
      expect(screen.getByRole('menuitem', { name: entry })).toBeVisible();
    });

    it.each([
      { situation: 'Enter takes the 3 it starts on', press: null, days: 3 },
      { situation: 'a choice of 14 days', press: '14 days', days: 14 },
      { situation: 'a number typed, then Enter', press: '5', days: 5 },
    ])('$situation asks for that many days, for this row', async ({ press, days }) => {
      const user = userEvent.setup();
      const { send, mutate } = aRow({ item: anItem({ waitingSince: '2026-08-12T10:00:00.000Z' }) });

      await chooseWait(user, 'Wait again…');
      const box = await screen.findByLabelText('Days to wait');
      if (press === null) await user.keyboard('{Enter}');
      else if (/^\d+$/u.test(press)) {
        await user.clear(box);
        await user.type(box, `${press}{Enter}`);
      } else await user.click(screen.getByRole('button', { name: press }));

      expect(mutate).not.toHaveBeenCalled();
      expect(send).toHaveBeenCalledTimes(1);
      expect(send).toHaveBeenCalledWith({
        name: 'wait_for_reply',
        payload: expect.objectContaining({ itemId: 'item-1', workspaceId: 'ws-work', days, timeZone: expect.any(String) }),
      });
      expect(screen.queryByLabelText('Days to wait')).toBeNull();
    });

    /**
     * "Choose in Settings how many days to wait for a reply" (issue 1465): off
     * the copy the tab holds, which is the one saved on the device when
     * offline, so the question never waits on a read. That the account's
     * choice reaches that copy is L2 (`follow-ups.test.ts`).
     */
    it.each([
      { situation: 'the days the account chose', followUpDays: 7, days: 7 },
      { situation: '3, where the Workspace held says nothing', followUpDays: undefined, days: 3 },
    ])('starts on $situation, without reading for them', async ({ followUpDays, days }) => {
      readTheWorkspace.mockClear();
      const user = userEvent.setup();
      const { send } = aRow(followUpDays === undefined ? {} : { followUpDays });

      await chooseWait(user, 'Wait for reply…');

      expect(await screen.findByLabelText('Days to wait')).toHaveValue(days);
      await user.keyboard('{Enter}');
      expect(send).toHaveBeenCalledWith({ name: 'wait_for_reply', payload: expect.objectContaining({ days }) });
      expect(readTheWorkspace).not.toHaveBeenCalled();
    });

    it.each([
      { situation: 'a waiting Item', over: { startedAt: '2026-08-11T10:00:00.000Z', waitingSince: '2026-08-12T10:00:00.000Z' } },
      { situation: 'an Item that is not waiting', over: {} },
    ])('the Status submenu of $situation lists the statuses, then a divider and the wait entries', async ({ over }) => {
      const user = userEvent.setup();
      aRow({ item: anItem(over) });

      await user.click(screen.getByLabelText('Item actions'));
      await openSubmenu(user, /^Status/, /^Wait/);

      const submenu = screen.getAllByRole('menu').at(-1)!;
      expect(
        Array.from(submenu.querySelectorAll('[role="menuitemradio"], [role="menuitem"], [role="separator"]')).map((node) =>
          node.getAttribute('role') === 'separator' ? '---' : (node.textContent ?? '').replace('✓', ''),
        ),
      ).toEqual(['To do', 'In progress', 'Done', '---', ...('waitingSince' in over ? ['Wait again…', 'Stop waiting'] : ['Wait for reply…'])]);
      // The row menu itself carries no wait entry any more.
      expect(within(screen.getAllByRole('menu')[0]!).queryAllByRole('menuitem', { name: /wait/i })).toEqual([]);
    });

    it('offers Wait again… then Stop waiting under Status while the Item waits, and Stop waiting alone ends the wait, sending the reply delay and the device’s zone', async () => {
      const user = userEvent.setup();
      const { send, mutate } = aRow({
        item: anItem({ startedAt: '2026-08-11T10:00:00.000Z', waitingSince: '2026-08-12T10:00:00.000Z' }),
        replyDays: 2,
      });

      await user.click(screen.getByRole('button', { name: 'Item actions' }));
      expect(await screen.findByRole('menuitem', { name: /^Status/ })).toHaveTextContent('In progress');
      await openSubmenu(user, /^Status/, 'Wait again…');
      const waitEntries = screen.getAllByRole('menuitem').map((entry) => entry.textContent).filter((text) => /wait/i.test(text ?? ''));
      expect(waitEntries).toEqual(['Wait again…', 'Stop waiting']);
      await user.click(screen.getByRole('menuitem', { name: 'Stop waiting' }));

      expect(mutate).not.toHaveBeenCalled();
      expect(send).toHaveBeenCalledTimes(1);
      expect(send).toHaveBeenCalledWith({
        name: 'stop_waiting',
        payload: expect.objectContaining({ itemId: 'item-1', workspaceId: 'ws-work', replyDays: 2, timeZone: expect.any(String) }),
      });
    });

    it('a right-click on the row opens the same wait entries as the three dots', async () => {
      const user = userEvent.setup();
      aRow({ item: anItem({ waitingSince: '2026-08-12T10:00:00.000Z' }) });

      fireEvent.contextMenu(screen.getByText('Make appointment with Novy'));
      await openSubmenu(user, /^Status/, 'Wait again…');

      expect(screen.getAllByRole('menuitem').map((entry) => entry.textContent).filter((text) => /wait/i.test(text ?? ''))).toEqual([
        'Wait again…',
        'Stop waiting',
      ]);
    });

    it('offers no Stop waiting on an Item that is not waiting', async () => {
      const user = userEvent.setup();
      aRow();

      await user.click(screen.getByRole('button', { name: 'Item actions' }));
      await openSubmenu(user, /^Status/, 'Wait for reply…');

      expect(screen.queryByRole('menuitem', { name: 'Stop waiting' })).toBeNull();
    });

    it.each(['0', '366', '2.5'])('asks nothing for %s days, and says what it takes', async (typed) => {
      const user = userEvent.setup();
      const { send } = aRow();

      await chooseWait(user, 'Wait for reply…');
      const box = await screen.findByLabelText('Days to wait');
      await user.clear(box);
      await user.type(box, `${typed}{Enter}`);

      expect(send).not.toHaveBeenCalled();
      expect(screen.getByRole('alert')).toHaveTextContent('Use a whole number from 1 to 365.');
    });
  });
});

describe('Capture', () => {
  /**
   * F1: which entries a menu carries, and what the row says about itself, are
   * the component's. That the entry's move actually settles the workspace, and
   * that the item then leaves every other Inbox, is a query and is proved
   * against a real store in
   * apps/api/tests/integration/http/panel-items.test.ts.
   */
  it('a row says nothing about which workspace it belongs to, even belonging to none yet', () => {
    aRow({ item: anItem({ workspaceDecided: false }) });

    expect(screen.queryByText('Any workspace')).toBeNull();
  });

  describe('the workspace you are looking at is one press away, and only where there is a question', () => {
    it.each([
      { situation: 'belonging to no workspace yet', decided: false, offered: true },
      { situation: 'belonging to this one already', decided: true, offered: false },
    ])('$situation', async ({ decided, offered }) => {
      const user = userEvent.setup();
      aRow({ item: anItem({ workspaceDecided: decided }), onMoveHere: vi.fn() });

      await user.click(screen.getByLabelText('Item actions'));
      await screen.findAllByRole('menuitem');
      const place = screen.queryByRole('menuitem', { name: /^Place/ });
      if (place) await openRowSubmenu(user, 'Place');

      expect(screen.queryByText('Move to this workspace') !== null).toBe(offered);
    });

    /**
     * A snapshot stored before the field existed is rehydrated without being
     * parsed again, so the field can simply be missing - and missing has to
     * read as *belongs here*. The other way round would put every item an old
     * copy holds into every workspace's Inbox at once.
     */
    it('takes an item from before the field as belonging where it is', async () => {
      const user = userEvent.setup();
      const { workspaceDecided: _, ...older } = anItem();
      aRow({ item: older as Item, onMoveHere: vi.fn() });

      await user.click(screen.getByLabelText('Item actions'));

      expect(screen.getAllByRole('menuitem')).not.toHaveLength(0);
      expect(screen.queryByText('Move to this workspace')).toBeNull();
    });

    it('asks for it when it is chosen', async () => {
      const user = userEvent.setup();
      const onMoveHere = vi.fn();
      aRow({ item: anItem({ workspaceDecided: false }), onMoveHere });

      await user.click(screen.getByLabelText('Item actions'));
      await chooseFromSubmenu(user, 'Place', 'Move to this workspace');

      expect(onMoveHere).toHaveBeenCalled();
    });
  });

  /**
   * F1: which surfaces carry the link, and that following it leaves the row's
   * own handling alone ("Open an Item at its source", issue 487). That a click
   * on a real anchor opens a new tab is the browser's, so what is asserted is
   * that it is one, with `target="_blank"`.
   */
  describe('an item that came from somewhere offers to open it there, and one that did not does not', () => {
    const teams = { source: 'teams' as const, sourceLink: 'https://teams.example/l/message/1' };

    it.each([
      { situation: 'from Teams with a link', item: teams, offered: true },
      { situation: 'from Teams with no link', item: { source: 'teams' as const }, offered: false },
      { situation: 'an item of your own', item: {}, offered: false },
      // A stored link is any URL the schema parses; only a web address is ever
      // drawn as one.
      {
        situation: 'from Teams with a link that is not a web address',
        item: { source: 'teams' as const, sourceLink: 'javascript:alert(1)' },
        offered: false,
      },
    ])('$situation', async ({ item, offered }) => {
      const user = userEvent.setup();
      aRow({ item: anItem(item), onOpen: vi.fn() });

      expect(screen.queryByRole('link', { name: 'Microsoft Teams' }) !== null).toBe(offered);

      await user.click(screen.getByLabelText('Item actions'));

      expect(screen.queryByRole('menuitem', { name: 'Open in Microsoft Teams' }) !== null).toBe(offered);
    });

    it.each([
      { where: 'the row', find: () => screen.getByRole('link', { name: 'Microsoft Teams' }) },
      {
        where: 'the menu',
        find: async () => {
          await userEvent.setup().click(screen.getByLabelText('Item actions'));
          return screen.findByRole('menuitem', { name: 'Open in Microsoft Teams' });
        },
      },
    ])('opens the original in a new tab from $where', async ({ find }) => {
      aRow({ item: anItem(teams) });

      const link = await find();

      expect(link).toHaveAttribute('href', teams.sourceLink);
      expect(link).toHaveAttribute('target', '_blank');
      expect(link).toHaveAttribute('rel', expect.stringContaining('noopener'));
    });

    it('does not also pick the row out or open its form when the row\'s own link is followed', async () => {
      const user = userEvent.setup();
      const onPick = vi.fn();
      const onEndSelection = vi.fn();
      const onOpen = vi.fn();
      aRow({
        item: anItem(teams),
        onOpen,
        selecting: { picked: false, revealed: true, held: true, onPickAlone: () => {}, onPick, onEndSelection },
      });
      const link = screen.getByRole('link', { name: 'Microsoft Teams' });

      await user.click(link);
      await user.keyboard('{Control>}');
      await user.click(link);
      await user.dblClick(link);

      expect(onPick).not.toHaveBeenCalled();
      expect(onEndSelection).not.toHaveBeenCalled();
      expect(onOpen).not.toHaveBeenCalled();
    });

    describe('on a phone a Gmail Item opens at its conversation from the row and from its menu, and on a computer at its stored link (issue 1837)', () => {
      const stored = 'https://mail.google.com/mail/?authuser=anna%40example.com#all/18f3c0';
      const phoneLinks = {
        gmail: {
          host: 'mail.google.com',
          path: '/mail/mu/mp/',
          mailboxParam: 'authuser',
          conversationFragment: 'cv/All Mail/',
          draftsFragment: 'tl/Drafts',
          notAConversationPrefix: 'message:',
        },
      };

      afterEach(() => vi.restoreAllMocks());

      it.each([
        { situation: 'on a phone', mobile: true, href: 'https://mail.google.com/mail/mu/mp/?authuser=anna%40example.com#cv/All%20Mail/18f3c0' },
        { situation: 'on a computer', mobile: false, href: stored },
      ])('$situation', async ({ mobile, href }) => {
        const user = userEvent.setup();
        if (mobile) {
          vi.spyOn(navigator, 'userAgent', 'get').mockReturnValue('Mozilla/5.0 (Linux; Android 14) Chrome/126.0 Mobile Safari/537.36');
        }
        aRow({ item: anItem({ source: 'gmail', sourceLink: stored, sourceId: '18f3c0' }), extra: { phoneLinks } });

        expect(screen.getByRole('link', { name: 'Gmail' })).toHaveAttribute('href', href);
        await user.click(screen.getByLabelText('Item actions'));
        expect(await screen.findByRole('menuitem', { name: 'Open in Gmail' })).toHaveAttribute('href', href);
      });
    });

    it('does not also open the form when the menu\'s Open in the source is chosen', async () => {
      const user = userEvent.setup();
      const onOpen = vi.fn();
      aRow({ item: anItem(teams), onOpen });

      await user.click(screen.getByLabelText('Item actions'));
      await user.click(await screen.findByRole('menuitem', { name: 'Open in Microsoft Teams' }));

      expect(onOpen).not.toHaveBeenCalled();
    });
  });
});

/**
 * Holding a row still to pick it out ("Start a selection with a long press, so
 * a phone can do it too", issue 170).
 *
 * Synthetic events on a fake clock, so what this proves is that the handlers
 * are attached, hand their numbers to the right decision, and stop waiting when
 * the gesture stops being a hold. How far is too far is tests/unit/hold.test.ts,
 * and that a thumb can do it at all is tests/e2e/selecting.test.ts.
 */

/** A finger down on the row, held for `ms`, having moved `dx`/`dy` first. */
function hold({
  ms = HOLD_MS,
  dx = 0,
  dy = 0,
  pointerType = 'touch',
  onto = 'listitem' as 'listitem' | 'menu',
  cancelled = false,
}: {
  ms?: number;
  dx?: number;
  dy?: number;
  pointerType?: string;
  onto?: 'listitem' | 'menu';
  cancelled?: boolean;
} = {}) {
  const row = screen.getByRole('listitem');
  const target = onto === 'menu' ? screen.getByLabelText('Item actions') : row;
  fireEvent.pointerDown(target, { pointerType, pointerId: 1, clientX: 0, clientY: 0 });
  if (dx !== 0 || dy !== 0) {
    fireEvent.pointerMove(row, { pointerType, pointerId: 1, clientX: dx, clientY: dy });
  }
  if (cancelled) fireEvent.pointerCancel(row, { pointerType, pointerId: 1 });
  act(() => {
    vi.advanceTimersByTime(ms);
  });
}

describe('Selection', () => {
  describe('a row held still is picked out, and anything else is not', () => {
    beforeEach(() => {
      vi.useFakeTimers();
    });
    afterEach(() => {
      vi.useRealTimers();
    });

    it('picks the row out once the finger has rested long enough', () => {
      const onPick = vi.fn();
      aRow({ selecting: { picked: false, revealed: false, held: false, onPickAlone: () => {}, onPick, onEndSelection: vi.fn() } });

      hold();

      expect(onPick).toHaveBeenCalledWith(false);
    });

    it('picks nothing on a press resting on the chip, which a swipe may start on but a hold may not', () => {
      const onPick = vi.fn();
      aRow({
        routingProposal: ON_A_PANEL,
        onAcceptRouting: () => {},
        selecting: { picked: false, revealed: false, held: false, onPickAlone: () => {}, onPick, onEndSelection: vi.fn() },
      });

      fireEvent.pointerDown(screen.getByRole('button', { name: /^On Compliance questions/ }), { pointerType: 'touch', pointerId: 1, clientX: 0, clientY: 0 });
      act(() => {
        vi.advanceTimersByTime(HOLD_MS);
      });

      expect(onPick).not.toHaveBeenCalled();
    });

    it('puts the row back where it started, however far the finger drifted', () => {
      // A hold allows a little drift, so the row can already be drawn a few
      // pixels across when the timer fires - and nothing moves it back
      // afterwards, because a spent gesture stops drawing. It would have stayed
      // there, mid-swipe, until the finger came off.
      const onPick = vi.fn();
      aRow({ selecting: { picked: false, revealed: false, held: false, onPickAlone: () => {}, onPick, onEndSelection: vi.fn() } });

      hold({ dx: HOLD_DRIFT_PX });

      expect(onPick).toHaveBeenCalledWith(false);
      expect(theSlidingPart()).not.toHaveStyle({
        transform: `translateX(${HOLD_DRIFT_PX}px)`,
      });
    });

    it.each([
      { situation: 'it has not rested long enough yet', ms: HOLD_MS - 50 },
      { situation: 'it set off across the row instead', dx: SWIPE_THRESHOLD_PX + 10 },
      { situation: 'it set off down the list instead', dy: 40 },
      { situation: 'the browser took the gesture for a scroll', cancelled: true },
      // A held mouse button is the beginning of a drag onto a panel, and a
      // desktop row shows its tick on hover.
      { situation: 'it was a mouse button being held down', pointerType: 'mouse' },
      // A touch that starts on a control belongs to that control, which is the
      // rule the swipe already keeps.
      { situation: 'it started on the row’s own menu', onto: 'menu' as const },
    ])('picks nothing out when $situation', (how) => {
      const onPick = vi.fn();
      aRow({ selecting: { picked: false, revealed: false, held: false, onPickAlone: () => {}, onPick, onEndSelection: vi.fn() } });

      hold(how);

      expect(onPick).not.toHaveBeenCalled();
    });

    it('is finished once it has picked the row out, whatever the finger does next', () => {
      // The finger is still down when a hold fires, and what it does afterwards
      // is still measured from where it started - so without a gesture that
      // knows it is spent, resting on a row and then sliding away picked the
      // row out *and* dismissed it.
      const onPick = vi.fn();
      const { mutate } = aRow({ selecting: { picked: false, revealed: false, held: false, onPickAlone: () => {}, onPick, onEndSelection: vi.fn() } });

      const row = screen.getByRole('listitem');
      fireEvent.pointerDown(row, { pointerType: 'touch', pointerId: 1, clientX: 0, clientY: 0 });
      act(() => {
        vi.advanceTimersByTime(HOLD_MS);
      });
      fireEvent.pointerMove(row, { pointerType: 'touch', pointerId: 1, clientX: -past, clientY: 0 });

      // Asserted here, with the finger still down: it does not draw the gesture
      // it will not make. The row would otherwise slide and name a dismissal
      // that has already been refused - and letting go puts it back either way,
      // so after the release the two are indistinguishable.
      //
      // Against the part that slides rather than the `li`, which stopped moving
      // when the band a swipe uncovers needed something to stay still behind.
      expect(theSlidingPart()).not.toHaveStyle({ transform: `translateX(${-past}px)` });
      expect(namedByTheRow()).toBeNull();

      fireEvent.pointerUp(row, { pointerType: 'touch', pointerId: 1, clientX: -past, clientY: 0 });

      expect(onPick).toHaveBeenCalledTimes(1);
      expect(mutate).not.toHaveBeenCalled();
    });

    it('stops waiting when the finger lifts, so a later tap is not a hold', () => {
      // The timer outlives the gesture unless something stops it: without that,
      // resting a moment on one row and letting go picked it out half a second
      // later, while the finger was somewhere else entirely.
      const onPick = vi.fn();
      aRow({ selecting: { picked: false, revealed: false, held: false, onPickAlone: () => {}, onPick, onEndSelection: vi.fn() } });

      const row = screen.getByRole('listitem');
      fireEvent.pointerDown(row, { pointerType: 'touch', pointerId: 1, clientX: 0, clientY: 0 });
      fireEvent.pointerUp(row, { pointerType: 'touch', pointerId: 1, clientX: 0, clientY: 0 });
      act(() => {
        vi.advanceTimersByTime(HOLD_MS * 2);
      });

      expect(onPick).not.toHaveBeenCalled();
    });

    it('leaves a row that cannot be picked out alone', () => {
      // A list drawn without a selection - a test harness, or a screen that
      // does not offer one - has nothing for a hold to pick out.
      aRow();

      expect(() => hold()).not.toThrow();
    });
  });

  /**
   * A click anywhere on the row, not only a checkbox ("Pick a row by
   * ctrl/shift-click instead of aiming for a checkbox, and suspend single-row
   * actions while a selection is held", issue 438), and never opening it
   * itself ("Require a double-click to open a row again, now that a plain
   * click opens it", issue 456) - opening is a double-click's or the menu's
   * own Open.
   *
   * Which rows a shift-click's span covers is still `afterClicking`'s, proved
   * in `selection.test.ts` - what is asked here is which call the row's click
   * handler makes, and when it ends a selection instead.
   */
  describe('a click anywhere on the row picks it, or ends a selection, and opens it only on a phone’s touch tap', () => {
    afterEach(() => {
      vi.unstubAllGlobals();
    });

    it('picks an unpicked row alone on a ctrl-click, nothing yet selected', () => {
      const onPick = vi.fn();
      aRow({ selecting: { picked: false, revealed: false, held: false, onPickAlone: () => {}, onPick, onEndSelection: vi.fn() } });

      fireEvent.click(screen.getByRole('listitem'), { ctrlKey: true });

      expect(onPick).toHaveBeenCalledWith(false);
    });

    it('picks the same way on a cmd-click', () => {
      const onPick = vi.fn();
      aRow({ selecting: { picked: false, revealed: false, held: false, onPickAlone: () => {}, onPick, onEndSelection: vi.fn() } });

      fireEvent.click(screen.getByRole('listitem'), { metaKey: true });

      expect(onPick).toHaveBeenCalledWith(false);
    });

    it('adds to a selection already held on a ctrl/cmd-click', () => {
      const onPick = vi.fn();
      aRow({ selecting: { picked: false, revealed: true, held: true, onPickAlone: () => {}, onPick, onEndSelection: vi.fn() } });

      fireEvent.click(screen.getByRole('listitem'), { ctrlKey: true });

      expect(onPick).toHaveBeenCalledWith(false);
    });

    it('reaches a span across rows on a shift-click', () => {
      const onPick = vi.fn();
      aRow({ selecting: { picked: false, revealed: true, held: true, onPickAlone: () => {}, onPick, onEndSelection: vi.fn() } });

      fireEvent.click(screen.getByRole('listitem'), { shiftKey: true });

      expect(onPick).toHaveBeenCalledWith(true);
    });

    it.each([
      { situation: 'nothing is picked', revealed: false, held: false },
      { situation: 'one row is picked', revealed: false, held: true },
      { situation: 'several rows are picked', revealed: true, held: true },
    ])('picks the row alone on a plain mouse click when $situation, and opens nothing', ({ revealed, held }) => {
      // "Pick a row with a plain click, and keep a single pick's own actions",
      // issue 1236. Opening is a double-click's or the menu's own Open.
      const onOpen = vi.fn();
      const onPick = vi.fn();
      const onPickAlone = vi.fn();
      const onEndSelection = vi.fn();
      aRow({ onOpen, selecting: { picked: false, revealed, held, onPickAlone, onPick, onEndSelection } });

      fireEvent.click(screen.getByRole('listitem'));

      expect(onPickAlone).toHaveBeenCalledOnce();
      expect(onOpen).not.toHaveBeenCalled();
      expect(onPick).not.toHaveBeenCalled();
      expect(onEndSelection).not.toHaveBeenCalled();
    });

    it('picks the row alone on a pen click as on a mouse click', () => {
      const onPickAlone = vi.fn();
      aRow({ selecting: { picked: false, revealed: false, held: false, onPickAlone, onPick: vi.fn(), onEndSelection: vi.fn() } });
      const row = screen.getByRole('listitem');

      fireEvent.pointerDown(row, { pointerType: 'pen', pointerId: 1, clientX: 0, clientY: 0 });
      fireEvent.click(row);

      expect(onPickAlone).toHaveBeenCalledOnce();
    });

    it('picks nothing on an alt-click, which belongs to the alt-double-click', () => {
      const onPickAlone = vi.fn();
      aRow({ selecting: { picked: false, revealed: false, held: false, onPickAlone, onPick: vi.fn(), onEndSelection: vi.fn() } });

      fireEvent.click(screen.getByRole('listitem'), { altKey: true });

      expect(onPickAlone).not.toHaveBeenCalled();
    });

    it.each([
      { where: 'a phone', width: A_PHONE, opens: 1 },
      { where: 'a screen with room for the Inbox beside the Dashboard', width: A_DESK, opens: 0 },
    ])('on a plain touch tap, nothing yet selected, opens the Item on $where only, and picks nothing', ({ width, opens }) => {
      onAScreen(width);
      const onOpen = vi.fn();
      const onPick = vi.fn();
      const onPickAlone = vi.fn();
      aRow({ onOpen, selecting: { picked: false, revealed: false, held: false, onPickAlone, onPick, onEndSelection: vi.fn() } });
      const row = screen.getByRole('listitem');

      fireEvent.pointerDown(row, { pointerType: 'touch', pointerId: 1, clientX: 0, clientY: 0 });
      fireEvent.click(row);

      expect(onOpen).toHaveBeenCalledTimes(opens);
      expect(onPick).not.toHaveBeenCalled();
      expect(onPickAlone).not.toHaveBeenCalled();
    });

    it('does not open the Item on the tap that ends a long press, which picked it', () => {
      onAScreen(A_PHONE);
      const onOpen = vi.fn();
      aRow({ onOpen, selecting: { picked: true, revealed: true, held: true, onPickAlone: () => {}, onPick: vi.fn(), onEndSelection: vi.fn() } });
      const row = screen.getByRole('listitem');

      fireEvent.pointerDown(row, { pointerType: 'touch', pointerId: 1, clientX: 0, clientY: 0 });
      fireEvent.click(row);

      expect(onOpen).not.toHaveBeenCalled();
    });

    it('extends a single pick on a plain touch tap, which a phone has in place of ctrl', () => {
      const onPick = vi.fn();
      const onPickAlone = vi.fn();
      aRow({ selecting: { picked: false, revealed: false, held: true, onPickAlone, onPick, onEndSelection: vi.fn() } });
      const row = screen.getByRole('listitem');

      fireEvent.pointerDown(row, { pointerType: 'touch', pointerId: 1, clientX: 0, clientY: 0 });
      fireEvent.click(row);

      expect(onPick).toHaveBeenCalledWith(false);
      expect(onPickAlone).not.toHaveBeenCalled();
    });

    it('toggles the row on a plain touch tap instead of opening it, while a selection is held', () => {
      // Touch has no ctrl key, so a tap is what it has instead, once a
      // selection is already held - the way past the first row, which still
      // needs a long press.
      const onOpen = vi.fn();
      const onPick = vi.fn();
      const onEndSelection = vi.fn();
      aRow({ onOpen, selecting: { picked: false, revealed: true, held: true, onPickAlone: () => {}, onPick, onEndSelection } });
      const row = screen.getByRole('listitem');

      fireEvent.pointerDown(row, { pointerType: 'touch', pointerId: 1, clientX: 0, clientY: 0 });
      fireEvent.click(row);

      expect(onPick).toHaveBeenCalledWith(false);
      expect(onOpen).not.toHaveBeenCalled();
      expect(onEndSelection).not.toHaveBeenCalled();
    });

    it('does not toggle a row a second time from the click that follows the hold which just picked it', () => {
      // The finger that just picked the row out with a long press is still the
      // one the browser turns into a click - without `held`, the row it had
      // just picked out was toggled straight back off.
      vi.useFakeTimers();
      const onPick = vi.fn();
      aRow({ selecting: { picked: false, revealed: false, held: false, onPickAlone: () => {}, onPick, onEndSelection: vi.fn() } });
      const row = screen.getByRole('listitem');

      fireEvent.pointerDown(row, { pointerType: 'touch', pointerId: 1, clientX: 0, clientY: 0 });
      act(() => {
        vi.advanceTimersByTime(HOLD_MS);
      });
      fireEvent.pointerUp(row, { pointerType: 'touch', pointerId: 1, clientX: 0, clientY: 0 });
      fireEvent.click(row);

      expect(onPick).toHaveBeenCalledTimes(1);
      vi.useRealTimers();
    });

    it('does not un-stick that suppression when a second finger lands on the row mid-hold', () => {
      // A second finger touching down is ignored as a swipe (`from.current`
      // already belongs to the first), but resetting `held` regardless would
      // un-stick the very suppression the first finger's hold just earned
      // (found in review, alongside the case above).
      vi.useFakeTimers();
      const onPick = vi.fn();
      aRow({ selecting: { picked: false, revealed: false, held: false, onPickAlone: () => {}, onPick, onEndSelection: vi.fn() } });
      const row = screen.getByRole('listitem');

      fireEvent.pointerDown(row, { pointerType: 'touch', pointerId: 1, clientX: 0, clientY: 0 });
      act(() => {
        vi.advanceTimersByTime(HOLD_MS);
      });
      fireEvent.pointerDown(row, { pointerType: 'touch', pointerId: 2, clientX: 5, clientY: 5 });
      fireEvent.pointerUp(row, { pointerType: 'touch', pointerId: 1, clientX: 0, clientY: 0 });
      fireEvent.click(row);

      expect(onPick).toHaveBeenCalledTimes(1);
      vi.useRealTimers();
    });

    it('leaves the row alone when the click landed on its own menu trigger', () => {
      // The trigger is a button inside the row, so its click bubbles here the
      // same way a double press on it does (above): without the guard, opening
      // the menu also opened the form.
      const onOpen = vi.fn();
      const onPick = vi.fn();
      aRow({ onOpen, selecting: { picked: false, revealed: false, held: false, onPickAlone: () => {}, onPick, onEndSelection: vi.fn() } });

      fireEvent.click(screen.getByLabelText('Item actions'));

      expect(onOpen).not.toHaveBeenCalled();
      expect(onPick).not.toHaveBeenCalled();
    });
  });

  /**
   * A selection suspends what a row's own menu and swipe would otherwise do,
   * so acting on one row while several are picked cannot happen through them -
   * except the routing chip, which is a carve-out.
   */
  describe('a selection suspends the row’s own menu and swipe, but not the routing chip', () => {
    it('marks the row’s own menu trigger unavailable while a selection is held, but keeps it reachable', async () => {
      // `aria-disabled` rather than native `disabled`, the same reason a
      // menu's own unavailable entries do (`RowMenu`, `MoveAStep`): it stays
      // in Tab order rather than silently dropping out of it.
      const user = userEvent.setup();
      aRow({ selecting: { picked: false, revealed: true, held: true, onPickAlone: () => {}, onPick: vi.fn(), onEndSelection: vi.fn() } });
      const trigger = screen.getByLabelText('Item actions');

      expect(trigger).toHaveAttribute('aria-disabled', 'true');
      expect(trigger).not.toBeDisabled();
      await user.click(trigger);
      expect(screen.queryByRole('menuitem', { name: /^Status/ })).toBeNull();
    });

    it.each([
      { situation: 'a selection held on another row', picked: false, revealed: true, shown: false },
      { situation: 'the row itself picked', picked: true, revealed: true, shown: false },
      { situation: 'no selection', picked: false, revealed: false, shown: true },
      { situation: 'the one row picked being this one', picked: true, revealed: false, shown: true },
      { situation: 'the one row picked being another', picked: false, revealed: false, shown: true },
    ])('offers the ✓ as a button only when it is not held out of reach, for $situation', ({ picked, revealed, shown }) => {
      aRow({ selecting: { picked, revealed, held: revealed, onPickAlone: vi.fn(), onPick: vi.fn(), onEndSelection: vi.fn() } });

      expect(screen.queryByRole('button', { name: 'Mark done' }) !== null).toBe(shown);
    });

    describe('a right-click on the row’s ✓ opens the statuses alone', () => {
      const STATUS_ENTRIES = ['To do', 'In progress', 'Done'];

      it.each([
        { situation: 'a To do item', over: {}, ticked: 'To do' },
        { situation: 'an In progress item', over: { startedAt: '2026-08-12T11:00:00.000Z' }, ticked: 'In progress' },
        {
          situation: 'a waiting In progress item, which stays In progress',
          over: { startedAt: '2026-08-12T11:00:00.000Z', waitingSince: '2026-08-12T10:00:00.000Z' },
          ticked: 'In progress',
        },
      ])('lists To do, In progress and Done, and nothing about the wait, for $situation, ticking $ticked', async ({ over, ticked }) => {
        aRow({ item: anItem(over) });

        fireEvent.contextMenu(screen.getByRole('button', { name: 'Mark done' }));

        const entries = await screen.findAllByRole('menuitemradio');
        expect(entries.map((entry) => entry.textContent?.replace('✓', ''))).toEqual(STATUS_ENTRIES);
        expect(entries.filter((entry) => entry.getAttribute('aria-checked') === 'true').map((entry) => entry.textContent?.replace('✓', ''))).toEqual([ticked]);
        expect(screen.queryAllByRole('menuitem')).toEqual([]);
      });

      it('sends the start-work command and reads In progress at once when In progress is picked', async () => {
        const user = userEvent.setup();
        const { mutate } = aRow();

        fireEvent.contextMenu(screen.getByRole('button', { name: 'Mark done' }));
        await user.click(await screen.findByRole('menuitemradio', { name: 'In progress' }));

        expect(mutate).toHaveBeenCalledTimes(1);
        expect(mutate).toHaveBeenCalledWith(
          expect.objectContaining({ name: 'set_started', payload: expect.objectContaining({ itemId: 'item-1', started: true }) }),
        );
      });

      it('sends nothing when the status the item is already in is picked', async () => {
        const user = userEvent.setup();
        const { mutate, send } = aRow();

        fireEvent.contextMenu(screen.getByRole('button', { name: 'Mark done' }));
        await user.click(await screen.findByRole('menuitemradio', { name: 'To do' }));

        expect(mutate).not.toHaveBeenCalled();
        expect(send).not.toHaveBeenCalled();
      });

      it('still opens the full row menu, Status included, on a right-click of the title, and not the ✓’s', async () => {
        aRow();

        fireEvent.contextMenu(screen.getByText('Make appointment with Novy'));

        expect(await screen.findByRole('menuitem', { name: /^Status/ })).toBeVisible();
        expect(screen.queryByRole('menuitemradio')).toBeNull();
      });

      it('does not open the full row menu as well', async () => {
        aRow();

        fireEvent.contextMenu(screen.getByRole('button', { name: 'Mark done' }));

        await screen.findAllByRole('menuitemradio');
        expect(screen.queryByRole('menuitem', { name: /^Status/ })).toBeNull();
      });

      it('moves a single pick on another row to this one, as a right-click anywhere on the row does', async () => {
        const onPickAlone = vi.fn();
        aRow({ selecting: { picked: false, revealed: false, held: true, onPickAlone, onPick: () => {}, onEndSelection: () => {} } });

        fireEvent.contextMenu(screen.getByRole('button', { name: 'Mark done' }));

        await screen.findAllByRole('menuitemradio');
        expect(onPickAlone).toHaveBeenCalledOnce();
      });
    });

    it('draws no ✓ on an Inbox row, whose menu still offers Status ▸ Done', async () => {
      const user = userEvent.setup();
      aRow({ extra: { inInbox: true } });

      expect(screen.queryByRole('button', { name: 'Mark done' })).toBeNull();

      await user.click(screen.getByRole('button', { name: 'Item actions' }));
      await user.click(await screen.findByRole('menuitem', { name: /^Status/ }));

      expect(await screen.findByRole('menuitemradio', { name: 'Done' })).toBeVisible();
    });

    it('draws the ✓ on a row that is not in the Inbox', () => {
      aRow({ extra: { inInbox: false } });

      expect(screen.getByRole('button', { name: 'Mark done' })).toBeInTheDocument();
    });

    it('leaves the menu trigger available and opening where nothing is selected', async () => {
      const user = userEvent.setup();
      aRow({ selecting: { picked: false, revealed: false, held: false, onPickAlone: () => {}, onPick: vi.fn(), onEndSelection: vi.fn() } });
      const trigger = screen.getByLabelText('Item actions');

      expect(trigger).not.toHaveAttribute('aria-disabled');
      await user.click(trigger);
      expect(await screen.findByRole('menuitem', { name: /^Status/ })).toBeVisible();
    });

    it('closes a menu already open when a selection starts elsewhere', async () => {
      // Disabling the trigger only refuses a *new* open - without this, a menu
      // opened before any row was picked stayed fully actionable once a
      // selection started (found in review).
      const user = userEvent.setup();
      const { rerenderSelecting } = aRow({
        selecting: { picked: false, revealed: false, held: false, onPickAlone: () => {}, onPick: vi.fn(), onEndSelection: vi.fn() },
      });
      await user.click(screen.getByLabelText('Item actions'));
      expect(await screen.findByRole('menuitem', { name: /^Status/ })).toBeVisible();

      rerenderSelecting({ picked: false, revealed: true, held: true, onPickAlone: () => {}, onPick: vi.fn(), onEndSelection: vi.fn() });

      expect(screen.queryByRole('menuitem', { name: /^Status/ })).toBeNull();
    });

    it('stays closed once the selection that closed it ends, rather than reopening on its own', async () => {
      // Forcing the menu shut while a selection is held has to forget that it
      // was ever asked to open - otherwise the moment the selection ends, the
      // stale "open" from before comes back and the menu reopens itself,
      // having asked nobody the second time (found in review).
      const user = userEvent.setup();
      const { rerenderSelecting } = aRow({
        selecting: { picked: false, revealed: false, held: false, onPickAlone: () => {}, onPick: vi.fn(), onEndSelection: vi.fn() },
      });
      await user.click(screen.getByLabelText('Item actions'));
      expect(await screen.findByRole('menuitem', { name: /^Status/ })).toBeVisible();
      rerenderSelecting({ picked: false, revealed: true, held: true, onPickAlone: () => {}, onPick: vi.fn(), onEndSelection: vi.fn() });
      expect(screen.queryByRole('menuitem', { name: /^Status/ })).toBeNull();

      rerenderSelecting({ picked: false, revealed: false, held: false, onPickAlone: () => {}, onPick: vi.fn(), onEndSelection: vi.fn() });

      expect(screen.queryByRole('menuitem', { name: /^Status/ })).toBeNull();
    });

    it('does not dismiss or file on a swipe while a selection is held', () => {
      const onMoveTo = vi.fn();
      const { mutate } = aRow({
        onMoveTo,
        selecting: { picked: false, revealed: true, held: true, onPickAlone: () => {}, onPick: vi.fn(), onEndSelection: vi.fn() },
      });

      swipe({ dx: -past });

      expect(mutate).not.toHaveBeenCalled();
      expect(onMoveTo).not.toHaveBeenCalled();
    });

    it('names no action while a selection is held, so the row promises nothing it will not do', () => {
      aRow({
        onMoveTo: vi.fn(),
        selecting: { picked: false, revealed: true, held: true, onPickAlone: () => {}, onPick: vi.fn(), onEndSelection: vi.fn() },
      });

      swipeAndHold({ dx: 160 });

      expect(namedByTheRow()).toBeNull();
    });

    it('keeps the routing chip clickable while a selection is held', async () => {
      const user = userEvent.setup();
      const onAcceptRouting = vi.fn();
      const onPick = vi.fn();
      const onOpen = vi.fn();
      aRow({
        routingProposal: ON_A_PANEL,
        onAcceptRouting,
        onOpen,
        selecting: { picked: false, revealed: true, held: true, onPickAlone: () => {}, onPick, onEndSelection: vi.fn() },
      });

      await user.click(screen.getByRole('button', { name: /^On Compliance questions/ }));

      expect(onAcceptRouting).toHaveBeenCalledOnce();
      expect(onOpen).not.toHaveBeenCalled();
      expect(onPick).not.toHaveBeenCalled();
    });
  });
});

const aRun = (overrides: Partial<AgentRun> = {}): AgentRun => ({
  id: '018f0000-0000-7000-8000-000000000071',
  itemId: 'item-1',
  agentId: 'agent-scope',
  agentName: 'Scope it',
  status: 'working',
  sessionUrl: 'https://claude.ai/code/session_01',
  reason: null,
  startedAt: new Date().toISOString(),
  waiting: false,
  ...overrides,
});

describe('Triage', () => {
  /** A phone: a finger for a pointer and no room for the Inbox beside the dashboards, as `ItemRow` asks the screen. */
  function onAPhone() {
    vi.stubGlobal('matchMedia', (query: string) => ({
      matches: query === '(pointer: coarse)',
      media: query,
      addEventListener: () => {},
      removeEventListener: () => {},
    }));
  }
  const teams = { source: 'teams' as const, sourceLink: 'https://teams.example/l/message/1' };
  const FOLLOWED_AT_A_LINK: Conversation = {
    itemId: 'item-1',
    source: 'gmail',
    conversationId: 't-1',
    link: 'https://mail.google.com/mail/#all/t-1',
    lastBy: 'them',
    lastFrom: 'Steven Noels',
    lastAt: '2026-08-12T09:00:00.000Z',
    lastExcerpt: 'Thursday?',
    messageCount: 1,
    startedAt: '2026-08-12T09:00:00.000Z',
    withWhom: 'Steven Noels',
  };

  describe('where a tap opens the Item, no part of a row’s second line leaves Cockpit (issue 2469)', () => {
    afterEach(() => {
      vi.unstubAllGlobals();
    });

    it.each([
      { situation: 'the source line', aRowWith: { item: anItem(teams) }, line: /Microsoft Teams/ },
      {
        situation: 'the line naming who wrote last in a followed conversation',
        aRowWith: { item: anItem({ source: 'gmail' }), extra: { conversation: FOLLOWED_AT_A_LINK } },
        line: /Steven/,
      },
      {
        situation: 'a Claude run chip with a session link',
        aRowWith: { extra: { openRun: aRun() } },
        line: /Claude is working/,
      },
    ])('$situation is plain text that a touch tap turns into opening the Item', ({ aRowWith, line }) => {
      onAPhone();
      const onOpen = vi.fn();
      aRow({ ...aRowWith, onOpen });

      const text = screen.getByText(line);

      expect(screen.queryByRole('link')).toBeNull();
      expect(screen.getByRole('listitem').textContent).not.toContain('↗');
      fireEvent.pointerDown(text, { pointerType: 'touch', pointerId: 1, clientX: 0, clientY: 0 });
      fireEvent.pointerUp(text, { pointerType: 'touch', pointerId: 1, clientX: 0, clientY: 0 });
      fireEvent.click(text);
      expect(onOpen).toHaveBeenCalledTimes(1);
    });

    it('leaves them links where the Inbox has room beside the dashboards, even with a finger', () => {
      vi.stubGlobal('matchMedia', (query: string) => ({
        matches: true,
        media: query,
        addEventListener: () => {},
        removeEventListener: () => {},
      }));
      aRow({ item: anItem(teams), extra: { openRun: aRun() } });

      expect(screen.getByRole('link', { name: /Microsoft Teams/ })).toHaveAttribute('href', teams.sourceLink);
      expect(screen.getByRole('link', { name: /Claude is working/ })).toHaveAttribute('href', 'https://claude.ai/code/session_01');
    });
  });
});

/**
 * F1: what the row draws of a run and what its own controls ask for - an Item
 * sent to Claude, and a run an Agent started before Agents were retired
 * ("Retire the agents' dock and routines, keeping what each agent knew", issue
 * 1165), which still names it. What the server keeps is
 * apps/api/tests/integration/http/claude-sends.test.ts's and
 * agent-runs-retired.test.ts's; the words for each run are
 * `agentRunChip.test.ts`'s. What is asked here is the wiring.
 */
describe('Agents', () => {
  describe('the row shows the run on its item', () => {
    it.each([
      { situation: 'starting', run: aRun({ status: 'starting', sessionUrl: null }), says: 'Scope it · Starting Claude…', link: null },
      { situation: 'working', run: aRun(), says: 'Scope it · Claude is working ↗', link: 'https://claude.ai/code/session_01' },
      { situation: 'waiting on you', run: aRun({ waiting: true }), says: 'Scope it · Claude is waiting on you ↗', link: 'https://claude.ai/code/session_01' },
      {
        situation: 'refused',
        run: aRun({ status: 'failed', sessionUrl: null, reason: 'The token is wrong or was revoked.' }),
        says: "Scope it · Claude didn't start",
        link: null,
      },
      { situation: 'started by a deleted agent', run: aRun({ agentName: null }), says: 'a deleted agent · Claude is working ↗', link: 'https://claude.ai/code/session_01' },
    ])('$situation', ({ run, says, link }) => {
      aRow({ extra: { openRun: run } });

      const chip = screen.getByText(says);
      expect(chip.getAttribute('href')).toBe(link);
      if (run.reason) expect(chip).toHaveAttribute('title', run.reason);
      // Amber, the colour of something asking for you, only while it is (issue 572).
      expect(chip.classList.contains('bg-due-soft')).toBe(run.waiting);
    });

    it('stops saying it is starting once it has taken too long, with nothing else redrawing the row', () => {
      vi.useFakeTimers();
      try {
        aRow({ extra: { openRun: aRun({ status: 'starting', sessionUrl: null, startedAt: new Date().toISOString() }) } });
        expect(screen.getByText('Scope it · Starting Claude…')).toBeInTheDocument();

        act(() => vi.advanceTimersByTime(STARTING_GIVES_UP_AFTER_MS + 10));

        expect(screen.getByText('Scope it · Unknown - check Claude')).toBeInTheDocument();
      } finally {
        vi.useRealTimers();
      }
    });
  });

  describe('the row’s menu sends it to Claude, and opens the session of a run', () => {
    it('offers the session link, and no Agent finished entry, while a run is open', async () => {
      const user = userEvent.setup();
      aRow({ onMoveTo: () => {}, extra: { openRun: aRun() } });

      await user.click(screen.getByLabelText('Item actions'));
      await screen.findAllByRole('menuitem');
      const names = screen.getAllByRole('menuitem').map((node) => node.textContent ?? '');

      expect(screen.getByRole('menuitem', { name: 'Open the Claude session ↗' })).toHaveAttribute(
        'href',
        'https://claude.ai/code/session_01',
      );
      expect(names.filter((name) => /Agent finished/.test(name))).toEqual([]);
    });

    describe('Send to Claude…', () => {
      const SENT = aRun({ agentId: '', agentName: null, sessionUrl: null, destination: 'cowork', stage: 'sent' });

      it('is offered on a desk-width row, the Inbox’s included, and opens the window for this row', async () => {
        const user = userEvent.setup();
        onAScreen(A_DESK);
        const onSendToClaude = vi.fn();
        aRow({ extra: { onSendToClaude } });

        await user.click(screen.getByLabelText('Item actions'));
        await user.click(await screen.findByRole('menuitem', { name: 'Send to Claude…' }));

        expect(onSendToClaude).toHaveBeenCalledTimes(1);
      });

      it.each([
        { situation: 'a phone', width: A_PHONE, run: undefined },
        { situation: 'a row Claude is already on', width: A_DESK, run: SENT },
      ])('is not offered on $situation', async ({ width, run }) => {
        const user = userEvent.setup();
        onAScreen(width);
        aRow({ extra: { onSendToClaude: vi.fn(), openRun: run } });

        await user.click(screen.getByLabelText('Item actions'));
        await screen.findAllByRole('menuitem');

        expect(screen.queryByRole('menuitem', { name: 'Send to Claude…' })).toBeNull();
      });

      it('says Sent to Cowork on the row, with no Agent named, in the Inbox as anywhere', () => {
        aRow({ extra: { openRun: SENT } });

        expect(screen.getByText('Sent to Cowork')).toBeInTheDocument();
        expect(screen.queryByText(/ · Sent to/)).toBeNull();
      });
    });

    it.each([
      { situation: 'the row’s ✓', run: aRun(), act: (user: ReturnType<typeof userEvent.setup>) => user.click(screen.getByRole('button', { name: 'Mark done' })), name: 'set_done', turned: { done: false }, named: aRun().id },
      { situation: 'Status ▸ Done', run: aRun(), act: (user: ReturnType<typeof userEvent.setup>) => chooseStatus(user, 'Done'), name: 'set_done', turned: { done: false }, named: aRun().id },
      { situation: 'Dismiss', run: aRun(), act: (user: ReturnType<typeof userEvent.setup>) => choose(user, 'Dismiss'), name: 'set_dismissed', turned: { dismissed: false }, named: aRun().id },
      { situation: 'the ✓ on a row with no run', run: undefined, act: (user: ReturnType<typeof userEvent.setup>) => user.click(screen.getByRole('button', { name: 'Mark done' })), name: 'set_done', turned: { done: false }, named: undefined },
    ])('Undo after $situation names the run it ended: $named', async ({ run, act, name, turned, named }) => {
      const user = userEvent.setup();
      const { send } = aRow({ extra: run ? { openRun: run } : {} });

      await act(user);
      await user.click(screen.getByRole('button', { name: 'Undo' }));

      const sent = (send.mock.calls as unknown as [{ name: string; payload: Record<string, unknown> }][])[0]![0];
      expect(sent).toMatchObject({ name, payload: { itemId: 'item-1', ...turned } });
      expect(sent.payload.reopensRunId).toBe(named);
    });

    describe('End Claude run', () => {
      const sentRun = (overrides: Partial<AgentRun> = {}) =>
        aRun({ agentId: '', agentName: null, destination: 'code', stage: 'ready', ...overrides });

      it('is offered under the session link while a run is open, and asks the server to end that run', async () => {
        const user = userEvent.setup();
        const { mutate } = aRow({ onMoveTo: () => {}, extra: { openRun: sentRun() } });

        await user.click(screen.getByLabelText('Item actions'));
        await screen.findAllByRole('menuitem');
        const names = screen.getAllByRole('menuitem').map((node) => node.textContent);
        await user.click(screen.getByRole('menuitem', { name: 'End Claude run' }));

        expect(names.slice(names.indexOf('Open the Claude session ↗'))[1]).toBe('End Claude run');
        expect(mutate).toHaveBeenCalledWith({
          name: 'end_claude_run',
          payload: expect.objectContaining({ itemId: 'item-1', runId: aRun().id }),
        });
      });

      it('is not offered where the Item has no open run', async () => {
        const user = userEvent.setup();
        aRow({ onMoveTo: () => {} });

        await user.click(screen.getByLabelText('Item actions'));
        await screen.findAllByRole('menuitem');

        expect(screen.queryByRole('menuitem', { name: 'End Claude run' })).toBeNull();
      });

      it('says the run could not come back where the server declines the Undo', async () => {
        const user = userEvent.setup();
        const { send } = aRow({ extra: { openRun: sentRun() } });
        send.mockResolvedValueOnce({ ok: true as const, applied: false });

        await user.click(screen.getByLabelText('Item actions'));
        await user.click(await screen.findByRole('menuitem', { name: 'End Claude run' }));
        await user.click(await screen.findByRole('button', { name: 'Undo' }));

        expect(await screen.findByText(/changed somewhere else/)).toBeInTheDocument();
      });

      it('offers Undo, which asks for exactly that run back', async () => {
        const user = userEvent.setup();
        const { send } = aRow({ extra: { openRun: sentRun() } });

        await user.click(screen.getByLabelText('Item actions'));
        await user.click(await screen.findByRole('menuitem', { name: 'End Claude run' }));
        await user.click(await screen.findByRole('button', { name: 'Undo' }));

        expect(send).toHaveBeenCalledWith({
          name: 'end_claude_run',
          payload: expect.objectContaining({ itemId: 'item-1', runId: aRun().id, reopen: true }),
        });
      });
    });

    describe('a Needs you chip with no session to open', () => {
      const linkless = aRun({
        agentId: '',
        agentName: null,
        sessionUrl: null,
        destination: 'code',
        folder: 'C:\\GitHub\\Cockpit',
        stage: 'needs_you',
        note: 'Should Level 3 cover LinkedIn messages or only email?',
      });

      it('opens a box with the question, where to answer, and End Claude run, which ends the run', async () => {
        const user = userEvent.setup();
        const { mutate } = aRow({ extra: { openRun: linkless } });

        await user.click(screen.getByRole('button', { name: 'Needs you' }));

        expect(await screen.findByText('Claude Code needs you')).toBeInTheDocument();
        expect(screen.getByText('“Should Level 3 cover LinkedIn messages or only email?”')).toBeInTheDocument();
        expect(screen.getByText('Running in Claude Code, folder C:\\GitHub\\Cockpit. Answer it there.')).toBeInTheDocument();

        await user.click(screen.getByRole('button', { name: 'End Claude run' }));

        expect(mutate).toHaveBeenCalledWith({
          name: 'end_claude_run',
          payload: expect.objectContaining({ itemId: 'item-1', runId: aRun().id }),
        });
        await waitFor(() => expect(screen.queryByText('Claude Code needs you')).toBeNull());
      });

      it('opens the session instead, with no box, where it has a link', () => {
        aRow({ extra: { openRun: { ...linkless, sessionUrl: 'https://claude.ai/code/session_01' } } });

        expect(screen.getByRole('link', { name: 'Needs you ↗' })).toHaveAttribute('href', 'https://claude.ai/code/session_01');
        expect(screen.queryByRole('button', { name: /Needs you/ })).toBeNull();
      });
    });
  });
});

describe('Suggestions', () => {
  describe('is named for what it is wherever a person meets it, and an item row has no entry for it', () => {
    it("offers nothing for the item's history in its menu", async () => {
      const user = userEvent.setup();
      aRow({ mayBeADuplicate: true, onSettleNotADuplicate: () => {} });

      await user.click(screen.getByRole('button', { name: 'Item actions' }));
      await screen.findAllByRole('menuitem');

      for (const entry of screen.getAllByRole('menuitem')) {
        expect(entry.textContent).not.toMatch(/Cockpit|refinement|suggestions|history/i);
      }
    });
  });
});

/**
 * F1: the item menu does not carry Copy link, which is on the form ("Item menu: a ⋮ menu halfway down the screen
 * scrolls though it would fit on the screen: let it move up to fit, and drop Category… and Copy link from it", issue
 * 2014). What the form's Copy link writes is tests/unit/components/ItemForm.test.tsx's.
 */
describe('Item editing', () => {
  describe('the menu offers neither Copy link nor Category…, whether opened by the three dots or by a right-click', () => {
    const teams = { source: 'teams' as const, sourceLink: 'https://teams.example/l/message/1' };
    const entries = async () => (await screen.findAllByRole('menuitem')).map((entry) => entry.textContent);

    it.each([
      { where: 'the three dots', open: (user: ReturnType<typeof userEvent.setup>) => user.click(screen.getByLabelText('Item actions')) },
      { where: 'a right-click', open: async () => void fireEvent.contextMenu(screen.getByRole('listitem')) },
    ])('a row filed on a Panel, from ', async ({ open }) => {
      const user = userEvent.setup();
      aRow({ item: anItem(teams), onOpen: vi.fn(), extra: { inInbox: false } });

      await open(user);

      const shown = await entries();
      expect(shown.slice(0, 2)).toEqual(['Open', 'Open in Microsoft Teams']);
      expect(shown).not.toContain('Copy link');
      expect(shown).not.toContain('Category…');
    });
  });
});

describe('Triage', () => {
  describe('Email ▸ Write… offers the Workspace’s mailboxes, asking which only where there are several, the last used first', () => {
    const WORK: Mailbox = { sourceAccountId: 'sa-work', connectorId: 'gmail', name: 'michael@work.example' };
    const HOME: Mailbox = { sourceAccountId: 'sa-home', connectorId: 'gmail', name: 'michael@home.example' };
    const FOLLOWED: Conversation = {
      itemId: 'item-1',
      source: 'gmail',
      conversationId: 't-1',
      link: 'https://mail.google.com/mail/#all/t-1',
      lastBy: 'them',
      lastFrom: 'Steven Noels',
      lastAt: '2026-08-12T09:00:00.000Z',
      lastExcerpt: 'Thursday?',
      messageCount: 1,
      startedAt: '2026-08-12T09:00:00.000Z',
      withWhom: 'Steven Noels',
    };
    let opened: { location: { href: string }; opener: unknown; close: ReturnType<typeof vi.fn> };
    /** Drafts still being made when a case ends, answered after it so the next case's press is not taken for a second one. */
    let making: ((link: string) => void)[] = [];
    const stillMaking = () => new Promise<string>((resolve) => making.push(resolve));

    // The chunk a click fetches before asking for the draft (emailDraftClick.ts), loaded once
    // here so a case waits on the click's behaviour, not on the module's first transform.
    beforeAll(async () => {
      await import('../../../src/emailDraftClick');
    });

    beforeEach(() => {
      opened = { location: { href: '' }, opener: {}, close: vi.fn() };
      vi.spyOn(window, 'open').mockReturnValue(opened as unknown as Window);
      mockMakeADraft.mockReset();
    });

    afterEach(async () => {
      for (const answer of making) answer('https://mail.google.com/mail/#drafts');
      making = [];
      await new Promise((resolve) => setTimeout(resolve, 0));
      vi.restoreAllMocks();
      localStorage.clear();
    });

    it('offers no Email ▸ where the Workspace has no mailbox', async () => {
      const user = userEvent.setup();
      aRow({ extra: { mailboxes: [] } });

      await user.click(screen.getByLabelText('Item actions'));

      expect(await screen.findByRole('menuitem', { name: /^Status/ })).toBeInTheDocument();
      expect(screen.queryByRole('menuitem', { name: /^Email/ })).toBeNull();
    });

    it('uses the one mailbox as it is, opening a tab at the click and drawing In progress and Draft started before any answer', async () => {
      const user = userEvent.setup();
      mockMakeADraft.mockReturnValue(stillMaking());
      aRow({ extra: { mailboxes: [WORK] } });

      await chooseEmail(user);

      expect(window.open).toHaveBeenCalledWith('', '_blank');
      await waitFor(() =>
        expect(mockMakeADraft).toHaveBeenCalledWith('ws-work', 'item-1', expect.objectContaining({ sourceAccountId: 'sa-work' })),
      );
      expect(await screen.findByText('Gmail · Draft started')).toBeInTheDocument();
      await user.click(screen.getByLabelText('Item actions'));
      expect(await screen.findByRole('menuitem', { name: /^Status/ })).toHaveTextContent('In progress');
    });

    it('points the tab at the draft once it is made', async () => {
      const user = userEvent.setup();
      mockMakeADraft.mockResolvedValue('https://mail.google.com/mail/#drafts?compose=m-1');
      aRow({ extra: { mailboxes: [WORK] } });

      await chooseEmail(user);

      await waitFor(() => expect(opened.location.href).toBe('https://mail.google.com/mail/#drafts?compose=m-1'));
    });

    describe('on a phone a draft opens on the source’s phone website: a reply in its conversation, anything else in Drafts (issue 1837)', () => {
      const PHONE_LINKS = {
        gmail: {
          host: 'mail.google.com',
          path: '/mail/mu/mp/',
          mailboxParam: 'authuser',
          conversationFragment: 'cv/All Mail/',
          draftsFragment: 'tl/Drafts',
          notAConversationPrefix: 'message:',
        },
      };
      const MADE = 'https://mail.google.com/mail/?authuser=michael%40work.example#drafts?compose=m-1';
      const aPhone = () =>
        vi
          .spyOn(navigator, 'userAgent', 'get')
          .mockReturnValue('Mozilla/5.0 (Linux; Android 14; SM-S911B) AppleWebKit/537.36 Chrome/126.0 Mobile Safari/537.36');

      it.each([
        {
          situation: 'Reply… on an Item following a conversation, on a phone',
          label: 'Reply…',
          phone: true,
          extra: { conversation: FOLLOWED },
          opens: 'https://mail.google.com/mail/mu/mp/?authuser=michael%40work.example#cv/All%20Mail/t-1',
        },
        {
          situation: 'Write…, on a phone',
          label: 'Write…',
          phone: true,
          extra: {},
          opens: 'https://mail.google.com/mail/mu/mp/?authuser=michael%40work.example#tl/Drafts',
        },
        { situation: 'Reply…, on a computer', label: 'Reply…', phone: false, extra: { conversation: FOLLOWED }, opens: MADE },
        { situation: 'Write…, on a computer', label: 'Write…', phone: false, extra: {}, opens: MADE },
      ])('$situation', async ({ label, phone, extra, opens }) => {
        const user = userEvent.setup();
        if (phone) aPhone();
        mockMakeADraft.mockResolvedValue(MADE);
        aRow({ extra: { mailboxes: [WORK], phoneLinks: PHONE_LINKS, ...extra } });

        await chooseEmail(user, label);

        await waitFor(() => expect(opened.location.href).toBe(opens));
      });
    });

    it('closes the tab, and says why beside the Item put back, where the draft was not made', async () => {
      const user = userEvent.setup();
      mockMakeADraft.mockRejectedValue(
        new DraftRefused("Couldn't make the draft: Google no longer accepts the sign-in. Connect again.", 502, true),
      );
      aRow({ extra: { mailboxes: [WORK] } });

      await chooseEmail(user);

      expect(await screen.findByText(/is back as it was\. Couldn't make the draft: Google no longer accepts the sign-in/)).toBeInTheDocument();
      expect(opened.close).toHaveBeenCalled();
      expect(screen.queryByText('Gmail · Draft started')).toBeNull();
    });

    it.each([
      { situation: 'the request failed in a way that may have left it In progress', failure: new DraftRefused('Something went wrong', 500) },
      // Nothing had changed, so nothing was put back (issue 1720).
      {
        situation: 'the mailbox would not say whether the draft started before is still there',
        failure: new DraftRefused("Couldn't make the draft: Gmail did not answer. Try again in a moment.", 502, false),
      },
      { situation: 'the draft was refused before anything changed', failure: new DraftRefused('A LinkedIn conversation is answered in LinkedIn.', 400) },
    ])('says why without claiming the Item is back where $situation', async ({ failure }) => {
      const user = userEvent.setup();
      mockMakeADraft.mockRejectedValue(failure);
      aRow({ extra: { mailboxes: [WORK] } });

      await chooseEmail(user);

      expect(await screen.findByText(new RegExp(failure.message.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')))).toBeInTheDocument();
      expect(screen.queryByText(/is back as it was/)).toBeNull();
    });

    it('makes no second draft for a second press while the first is still being made', async () => {
      const user = userEvent.setup();
      mockMakeADraft.mockReturnValue(stillMaking());
      aRow({ extra: { mailboxes: [WORK] } });

      await chooseEmail(user);
      await chooseEmail(user);

      await waitFor(() => expect(mockMakeADraft).toHaveBeenCalled());
      expect(mockMakeADraft).toHaveBeenCalledTimes(1);
      expect(window.open).toHaveBeenCalledTimes(1);
    });

    it('asks which of two mailboxes, the last used first', async () => {
      const user = userEvent.setup();
      localStorage.setItem('cockpit.lastMailbox', JSON.stringify({ 'ws-work': 'sa-home' }));
      mockMakeADraft.mockReturnValue(stillMaking());
      aRow({ extra: { mailboxes: [WORK, HOME] } });

      await user.click(screen.getByLabelText('Item actions'));
      await openSubmenu(user, /^Email/, 'Write…');
      await user.keyboard('{ArrowRight}');
      const asked = await screen.findAllByRole('menuitem', { name: /^michael@/ });

      expect(asked.map((one) => one.textContent)).toEqual(['michael@home.exampleGmail', 'michael@work.exampleGmail']);
      await user.keyboard('{ArrowDown}{Enter}');
      await waitFor(() =>
        expect(mockMakeADraft).toHaveBeenCalledWith('ws-work', 'item-1', expect.objectContaining({ sourceAccountId: 'sa-work' })),
      );
    });

    it.each([
      { situation: 'following nothing', conversation: undefined, offers: ['Write…', 'Follow an email…'] },
      { situation: 'a followed Gmail conversation', conversation: FOLLOWED, offers: ['Write…', 'Reply…', 'Stop following'] },
      { situation: 'a followed LinkedIn conversation', conversation: { ...FOLLOWED, conversationId: 'linkedin:2-abc' }, offers: null },
      { situation: 'a followed Outlook conversation no mailbox reads', conversation: { ...FOLLOWED, source: 'outlook' }, offers: ['Stop following'] },
    ])('offers $offers under Email ▸ on an Item $situation, and nothing else there', async ({ conversation, offers }) => {
      const user = userEvent.setup();
      aRow({ extra: { mailboxes: [WORK], ...(conversation ? { conversation } : {}) } });

      await user.click(screen.getByLabelText('Item actions'));
      await screen.findByRole('menuitem', { name: /^Status/ });

      if (!offers) {
        expect(screen.queryByRole('menuitem', { name: /^Email/ })).toBeNull();
        return;
      }
      await openSubmenu(user, /^Email/, offers[0]!);
      expect(within(screen.getAllByRole('menu').at(-1)!).getAllByRole('menuitem').map((entry) => entry.textContent)).toEqual(offers);
    });

    it('names LinkedIn and opens the LinkedIn conversation, from the row and from its menu, on an Item a Gmail notification brought in', async () => {
      const user = userEvent.setup();
      const link = 'https://www.linkedin.com/messaging/thread/2-abc/';
      aRow({
        item: anItem({ source: 'gmail', sourceLink: 'https://mail.google.com/mail/#all/t-1' }),
        extra: { conversation: { ...FOLLOWED, conversationId: 'linkedin:2-abc', link } },
      });

      expect(screen.getByRole('link', { name: /^LinkedIn · Steven / })).toHaveAttribute('href', link);
      await user.click(screen.getByLabelText('Item actions'));

      expect(await screen.findByRole('menuitem', { name: 'Open in LinkedIn' })).toHaveAttribute('href', link);
      expect(screen.queryByRole('menuitem', { name: 'Open in Gmail' })).toBeNull();
    });

    it('offers Reply… but neither Write… nor Stop following on an Item its Gmail connection brought in, which follows through the star', async () => {
      const user = userEvent.setup();
      aRow({ item: anItem({ source: 'gmail' }), extra: { mailboxes: [WORK], conversation: FOLLOWED } });

      await user.click(screen.getByLabelText('Item actions'));
      await screen.findByRole('menuitem', { name: /^Status/ });
      await openSubmenu(user, /^Email/, 'Reply…');

      expect(within(screen.getAllByRole('menu').at(-1)!).getAllByRole('menuitem').map((entry) => entry.textContent)).toEqual(['Reply…']);
    });

    it('opens the list of emails for the Item from Follow an email…, asking nothing of the server yet', async () => {
      const user = userEvent.setup();
      const { send, mutate } = aRow({ extra: { mailboxes: [WORK] } });

      await chooseEmail(user, 'Follow an email…');

      expect(mockAskToFollowAnEmail).toHaveBeenCalledWith({ workspaceId: 'ws-work', itemId: 'item-1', label: 'Make appointment with Novy' });
      expect(send).not.toHaveBeenCalled();
      expect(mutate).not.toHaveBeenCalled();
    });

    it('offers no Follow an email… on a finished Item', async () => {
      const user = userEvent.setup();
      aRow({ item: anItem({ completedAt: '2026-08-12T10:00:00.000Z' }), extra: { mailboxes: [WORK] } });

      await user.click(screen.getByLabelText('Item actions'));
      await openSubmenu(user, /^Email/, 'Write…');

      expect(within(screen.getAllByRole('menu').at(-1)!).queryByRole('menuitem', { name: 'Follow an email…' })).toBeNull();
    });

    it('Stop following under Email ▸ sends stop_following for the Item, and no wait command', async () => {
      const user = userEvent.setup();
      const { send, mutate } = aRow({ item: anItem({ waitingSince: '2026-08-12T10:00:00.000Z' }), extra: { mailboxes: [WORK], conversation: FOLLOWED } });

      await chooseEmail(user, 'Stop following');

      expect(mutate).not.toHaveBeenCalled();
      expect(send).toHaveBeenCalledTimes(1);
      expect(send).toHaveBeenCalledWith({ name: 'stop_following', payload: expect.objectContaining({ itemId: 'item-1', workspaceId: 'ws-work' }) });
    });

    it('says why in the undo bar where Stop following is refused', async () => {
      const user = userEvent.setup();
      const { send } = aRow({ extra: { mailboxes: [WORK], conversation: FOLLOWED } });
      send.mockRejectedValueOnce(new Error('That item is locked.'));

      await chooseEmail(user, 'Stop following');

      expect(await screen.findByText(/still follows its email/)).toBeVisible();
    });

    it('offers no Stop following on a finished Item', async () => {
      const user = userEvent.setup();
      aRow({ item: anItem({ completedAt: '2026-08-12T10:00:00.000Z' }), extra: { mailboxes: [WORK], conversation: FOLLOWED } });

      await user.click(screen.getByLabelText('Item actions'));
      await screen.findByRole('menuitem', { name: /^Status/ });

      expect(screen.queryByRole('menuitem', { name: 'Stop following' })).toBeNull();
    });

    it('offers Email ▸ Write… on an Item no Workspace holds yet, and no Email in a new child… anywhere', async () => {
      const user = userEvent.setup();
      aRow({ item: anItem({ workspaceDecided: false }), extra: { mailboxes: [WORK] } });

      await user.click(screen.getByLabelText('Item actions'));
      await openSubmenu(user, /^Email/, 'Write…');

      expect(screen.queryByRole('menuitem', { name: 'Email in a new child…' })).toBeNull();
      expect(screen.queryByRole('menuitem', { name: 'Email…' })).toBeNull();
    });

    it('asks which mailbox for Write… with the last used first, and the menu is its own: Email ▸ holds just Write…', async () => {
      const user = userEvent.setup();
      localStorage.setItem('cockpit.lastMailbox', JSON.stringify({ 'ws-work': 'sa-home' }));
      aRow({ extra: { mailboxes: [WORK, HOME] } });

      await user.click(screen.getByLabelText('Item actions'));
      await openSubmenu(user, /^Email/, 'Write…');
      expect(screen.queryByRole('menuitem', { name: /^Email in a new child…/ })).toBeNull();
      await user.keyboard('{ArrowRight}');

      const asked = await screen.findAllByRole('menuitem', { name: /@/ });
      expect(screen.getByText('From')).toBeInTheDocument();
      expect(asked.map((one) => one.textContent)).toEqual(['michael@home.exampleGmail', 'michael@work.exampleGmail']);
    });
  });

  describe('the mailbox choice heads its mailboxes From and gives each its connection name over its source', () => {
    const GMAIL: Mailbox = { sourceAccountId: 'sa-gmail', connectorId: 'gmail', name: 'vanhoutte.michael@gmail.com' };
    const OUTLOOK: Mailbox = { sourceAccountId: 'sa-outlook', connectorId: 'outlook', name: 'michael@work.example' };
    const SECOND_GMAIL: Mailbox = { sourceAccountId: 'sa-gmail-2', connectorId: 'gmail', name: 'michael@home.example' };
    const NAMES = { gmail: 'Gmail', outlook: 'Outlook' };
    const theChoice = async (mailboxes: Mailbox[], user = userEvent.setup()) => {
      aRow({ extra: { mailboxes, sourceNames: NAMES } });
      await user.click(screen.getByLabelText('Item actions'));
      await openSubmenu(user, /^Email/, 'Write…');
      await user.keyboard('{ArrowRight}');
      return user;
    };

    afterEach(() => {
      vi.restoreAllMocks();
      localStorage.clear();
    });

    it('opens with From, then the two mailboxes, each its name over its source', async () => {
      await theChoice([GMAIL, OUTLOOK]);

      const asked = await screen.findAllByRole('menuitem', { name: /@/ });
      expect(screen.getByText('From')).toBeInTheDocument();
      expect(asked.map((one) => one.textContent)).toEqual(['vanhoutte.michael@gmail.comGmail', 'michael@work.exampleOutlook']);
      expect(within(asked[0]!).getByText('Gmail')).toBeInTheDocument();
      expect(within(asked[1]!).getByText('Outlook')).toBeInTheDocument();
    });

    it('lets the keyboard land only on the mailboxes, and does nothing on a click of From', async () => {
      const user = await theChoice([GMAIL, OUTLOOK]);
      await screen.findAllByRole('menuitem', { name: /@/ });

      expect(screen.getByText('From')).not.toHaveAttribute('role', 'menuitem');
      await user.click(screen.getByText('From'));
      expect(mockMakeADraft).not.toHaveBeenCalled();
      await user.keyboard('{ArrowDown}');
      expect(screen.getByRole('menuitem', { name: /vanhoutte\.michael@gmail\.com/ })).toHaveFocus();
    });

    it('reads two connections of one source each by its own name over the same source, the last used first', async () => {
      localStorage.setItem('cockpit.lastMailbox', JSON.stringify({ 'ws-work': 'sa-gmail-2' }));
      await theChoice([GMAIL, SECOND_GMAIL]);

      const asked = await screen.findAllByRole('menuitem', { name: /@/ });
      expect(asked.map((one) => one.textContent)).toEqual(['michael@home.exampleGmail', 'vanhoutte.michael@gmail.comGmail']);
    });

    it('shows a name past the limit whole on hover, its line cut by the menu', async () => {
      const long: Mailbox = { ...OUTLOOK, name: 'a.very.long.shared.mailbox.address.for.the.whole.team@subsidiary.example.com' };
      await theChoice([GMAIL, long]);

      const name = await screen.findByText(long.name);
      expect(name).toHaveAttribute('title', long.name);
      expect(name).toHaveClass('truncate');
    });

    it('makes the draft at the mailbox picked', async () => {
      const user = await theChoice([GMAIL, OUTLOOK]);
      mockMakeADraft.mockReturnValue(new Promise<string>(() => {}));
      vi.spyOn(window, 'open').mockReturnValue({ location: { href: '' }, opener: {}, close: vi.fn() } as unknown as Window);

      await user.click(await screen.findByRole('menuitem', { name: /michael@work\.example/ }));

      await waitFor(() =>
        expect(mockMakeADraft).toHaveBeenCalledWith('ws-work', 'item-1', expect.objectContaining({ sourceAccountId: 'sa-outlook' })),
      );
    });

    it('asks nothing and heads nothing where there is one mailbox', async () => {
      const user = userEvent.setup();
      aRow({ extra: { mailboxes: [GMAIL], sourceNames: NAMES } });

      await user.click(screen.getByLabelText('Item actions'));

      await openSubmenu(user, /^Email/, 'Write…');
      expect(screen.queryByText('From')).toBeNull();
    });

    /**
     * *Write…* on an Item that already follows an email warns first ("Mail follow-up: Write… isn't offered on an Item that already
     * follows an email", issue 2072): F1, with the draft's request replaced at the client's edge. That the old email is paused and
     * dropped by the store is apps/api/tests/integration/connectors/drafts-on-the-host.test.ts's.
     */
    describe('Write… on an Item that follows an email asks before a new email takes its place', () => {
      const WORK: Mailbox = { sourceAccountId: 'sa-work', connectorId: 'gmail', name: 'michael@work.example' };
      const FOLLOWED: Conversation = {
        itemId: 'item-1',
        source: 'gmail',
        conversationId: 't-1',
        link: 'https://mail.google.com/mail/#all/t-1',
        lastBy: 'you',
        lastFrom: null,
        lastAt: '2026-08-12T09:00:00.000Z',
        lastExcerpt: 'Thursday?',
        messageCount: 1,
        startedAt: '2026-08-12T09:00:00.000Z',
        withWhom: 'Steven Noels',
      };
      beforeEach(() => {
        vi.spyOn(window, 'open').mockReturnValue({ location: { href: '' }, opener: {}, close: vi.fn() } as unknown as Window);
        mockMakeADraft.mockReset();
      });
      afterEach(async () => {
        // A warning left open would leave the page behind it unclickable for the next case.
        const left = screen.queryByRole('button', { name: 'Cancel' });
        if (left) await userEvent.click(left);
        await new Promise((resolve) => setTimeout(resolve, 0));
        vi.restoreAllMocks();
        localStorage.clear();
      });
      beforeEach(() => {
        mockMakeADraft.mockResolvedValue('https://mail.google.com/mail/#drafts');
      });

      /** The row on an Item of its own (an earlier draft that never answers keeps its Item starting), the warning beside it, and Write… pressed. */
      async function pressed(extra: Partial<React.ComponentProps<typeof ItemRow>>, id = 'item-warn') {
        const user = userEvent.setup();
        render(<ReplaceAsk />);
        aRow({ item: anItem({ id }), extra: { mailboxes: [WORK], ...extra } });
        await chooseEmail(user, 'Write…');
        return user;
      }

      it('names the one it follows, focuses Cancel, and has asked for nothing and opened no tab', async () => {
        await pressed({ conversation: { ...FOLLOWED, itemId: 'item-warn', withWhom: 'Marc' } });

        const box = await screen.findByRole('dialog');
        expect(within(box).getByText('Write a new email?')).toBeInTheDocument();
        expect(box).toHaveTextContent('This item already follows your email with Marc. A new email takes its place, and the item stops following that one.');
        expect(within(box).getAllByRole('button').map((one) => one.textContent)).toEqual(['Cancel', 'Reply instead', 'Write a new email']);
        await waitFor(() => expect(within(box).getByRole('button', { name: 'Cancel' })).toHaveFocus());
        expect(window.open).not.toHaveBeenCalled();
        expect(mockMakeADraft).not.toHaveBeenCalled();
      });

      it('says “an email” where the followed one names nobody', async () => {
        await pressed({ conversation: { ...FOLLOWED, itemId: 'item-warn', withWhom: null } });

        expect(await screen.findByRole('dialog')).toHaveTextContent('This item already follows an email. A new email takes its place');
      });

      it('sends nothing and leaves the row as it was on Cancel', async () => {
        const user = await pressed({ conversation: { ...FOLLOWED, itemId: 'item-warn' } });

        await user.click(await screen.findByRole('button', { name: 'Cancel' }));

        expect(screen.queryByRole('dialog')).toBeNull();
        expect(mockMakeADraft).not.toHaveBeenCalled();
        expect(window.open).not.toHaveBeenCalled();
        expect(screen.queryByText('Gmail · Draft started')).toBeNull();
      });

      it('replies in the followed email on Reply instead, as Reply… does, replacing nothing', async () => {
        const user = await pressed({ conversation: { ...FOLLOWED, itemId: 'item-warn' } });

        await user.click(await screen.findByRole('button', { name: 'Reply instead' }));

        await waitFor(() => expect(mockMakeADraft).toHaveBeenCalledWith('ws-work', 'item-warn', expect.objectContaining({ sourceAccountId: 'sa-work' })));
        expect(mockMakeADraft.mock.calls[0]![2]).not.toHaveProperty('replaceFollowed');
      });

      it('asks for a draft that replaces the followed email on Write a new email, drawing the new one started', async () => {
        // Still being made, so the row draws what the click shows; its Item is its own, as one that never answers would keep the next case's starting.
        mockMakeADraft.mockReturnValue(new Promise<string>(() => {}));
        const user = await pressed({ conversation: { ...FOLLOWED, itemId: 'item-new' } }, 'item-new');

        await user.click(await screen.findByRole('button', { name: 'Write a new email' }));

        await waitFor(() =>
          expect(mockMakeADraft).toHaveBeenCalledWith('ws-work', 'item-new', expect.objectContaining({ sourceAccountId: 'sa-work', replaceFollowed: true })),
        );
        expect(window.open).toHaveBeenCalledTimes(1);
        expect(await screen.findByText('Gmail · Draft started')).toBeInTheDocument();
        // The followed email is not what the row draws meanwhile.
        expect(screen.queryByText(/Steven Noels/)).toBeNull();
      });

      it('asks nothing on Write… where the Item follows nothing', async () => {
        const user = userEvent.setup();
        render(<ReplaceAsk />);
        aRow({ item: anItem({ id: 'item-none' }), extra: { mailboxes: [WORK] } });

        await chooseEmail(user, 'Write…');

        expect(screen.queryByRole('dialog')).toBeNull();
        await waitFor(() => expect(mockMakeADraft).toHaveBeenCalledWith('ws-work', 'item-none', expect.not.objectContaining({ replaceFollowed: true })));
      });
    });
  });
});

describe('Triage', () => {
  /**
   * The box Email… and Reply… ask before a draft, where Claude can write it ("Mail
   * follow-up: Reply… in Gmail makes an empty draft…", issue 1730): the row's
   * wiring to it and the box's own state, F1 with the draft's request replaced at
   * the client's edge. That the request carries the points through to the draft is
   * the Worker's (apps/api/tests/integration/connectors/drafts-on-the-host.test.ts).
   */
  describe('Email… and Reply… first ask what Claude should say, where Claude can write the draft', () => {
    const CLAUDE: Mailbox = { sourceAccountId: 'sa-work', connectorId: 'gmail', name: 'michael@work.example', claudeDrafts: true };
    const FOLLOWED: Conversation = {
      itemId: 'item-1',
      source: 'gmail',
      conversationId: 't-1',
      link: 'https://mail.google.com/mail/#all/t-1',
      lastBy: 'them',
      lastFrom: 'Steven Noels',
      lastAt: '2026-08-12T09:00:00.000Z',
      lastExcerpt: 'Thursday?',
      messageCount: 1,
      startedAt: '2026-08-12T09:00:00.000Z',
      withWhom: 'Steven Noels',
    };
    const QUESTION = /Anything Claude should say\?/;
    let opened: { location: { href: string }; opener: unknown; close: ReturnType<typeof vi.fn> };

    beforeAll(async () => {
      await import('../../../src/emailDraftClick');
    });

    beforeEach(() => {
      opened = { location: { href: '' }, opener: {}, close: vi.fn() };
      vi.spyOn(window, 'open').mockReturnValue(opened as unknown as Window);
      mockMakeADraft.mockReset();
      mockMakeADraft.mockResolvedValue('https://mail.google.com/mail/#drafts');
    });

    afterEach(async () => {
      await new Promise((resolve) => setTimeout(resolve, 0));
      vi.restoreAllMocks();
      localStorage.clear();
    });

    /** The row, the box beside it, and Email ▸ Write… (or Reply…) pressed. */
    async function pressed(extra: Partial<React.ComponentProps<typeof ItemRow>>, label = 'Write…') {
      const user = userEvent.setup();
      render(<DraftAsk />);
      // An Item of its own: an earlier case's draft that never answers keeps its Item "starting" for the rest of the file.
      aRow({ item: anItem({ id: 'item-box' }), extra });
      await chooseEmail(user, label);
      return user;
    }

    it('asks before any tab is opened or any draft is asked for, and says which Item it is for', async () => {
      await pressed({ mailboxes: [CLAUDE] });

      expect(await screen.findByRole('textbox', { name: QUESTION })).toBeInTheDocument();
      expect(screen.getByText('(optional)')).toBeInTheDocument();
      expect(within(screen.getByRole('dialog')).getByText('Make appointment with Novy')).toBeInTheDocument();
      expect(window.open).not.toHaveBeenCalled();
      expect(mockMakeADraft).not.toHaveBeenCalled();
    });

    it('draws Cancel, Write it myself and Draft with Claude in that order', async () => {
      await pressed({ mailboxes: [CLAUDE] });

      const box = await screen.findByRole('dialog');
      expect(within(box).getAllByRole('button').map((one) => one.textContent)).toEqual(['Cancel', 'Write it myself', 'Draft with Claude']);
    });

    it('asks Claude for the draft with the points typed, opening the tab with that press', async () => {
      const user = await pressed({ mailboxes: [CLAUDE] });

      await user.type(await screen.findByRole('textbox', { name: QUESTION }), 'only after 8pm');
      await user.click(screen.getByRole('button', { name: 'Draft with Claude' }));

      expect(window.open).toHaveBeenCalledTimes(1);
      await waitFor(() =>
        expect(mockMakeADraft).toHaveBeenCalledWith(
          'ws-work',
          'item-box',
          expect.objectContaining({ sourceAccountId: 'sa-work', withClaude: true, points: 'only after 8pm' }),
        ),
      );
      await waitFor(() => expect(opened.location.href).toBe('https://mail.google.com/mail/#drafts'));
      expect(screen.queryByRole('dialog')).toBeNull();
    });

    it('asks Claude for a draft with no points when none are typed', async () => {
      const user = await pressed({ mailboxes: [CLAUDE] });

      await user.click(await screen.findByRole('button', { name: 'Draft with Claude' }));

      await waitFor(() => expect(mockMakeADraft).toHaveBeenCalledWith('ws-work', 'item-box', expect.objectContaining({ withClaude: true, points: '' })));
    });

    it('makes the empty draft level 1 makes, without Claude, from Write it myself', async () => {
      const user = await pressed({ mailboxes: [CLAUDE] });

      await user.click(await screen.findByRole('button', { name: 'Write it myself' }));

      expect(window.open).toHaveBeenCalledTimes(1);
      await waitFor(() => expect(mockMakeADraft).toHaveBeenCalledTimes(1));
      expect(mockMakeADraft.mock.calls[0]![2]).not.toHaveProperty('withClaude');
      expect(mockMakeADraft.mock.calls[0]![2]).not.toHaveProperty('points');
    });

    it('disables Write it myself once anything is typed, so typed points are never thrown away, and enables it again when cleared', async () => {
      const user = await pressed({ mailboxes: [CLAUDE] });
      const field = await screen.findByRole('textbox', { name: QUESTION });
      const writeMyself = screen.getByRole('button', { name: 'Write it myself' });
      expect(writeMyself).toBeEnabled();

      await user.type(field, 'x');
      expect(writeMyself).toBeDisabled();
      await user.clear(field);
      expect(writeMyself).toBeEnabled();
    });

    it('opens no tab and asks nothing of the server on Cancel', async () => {
      const user = await pressed({ mailboxes: [CLAUDE] });

      await user.click(await screen.findByRole('button', { name: 'Cancel' }));

      expect(screen.queryByRole('dialog')).toBeNull();
      expect(window.open).not.toHaveBeenCalled();
      expect(mockMakeADraft).not.toHaveBeenCalled();
    });

    it('opens empty every time, the points typed before not kept', async () => {
      const user = await pressed({ mailboxes: [CLAUDE] });
      await user.type(await screen.findByRole('textbox', { name: QUESTION }), 'only after 8pm');
      await user.click(screen.getByRole('button', { name: 'Cancel' }));

      await chooseEmail(user);

      expect(await screen.findByRole('textbox', { name: QUESTION })).toHaveValue('');
    });

    it('says Claude could not draft it beside the Item put back, and opens nothing, where the Worker says so', async () => {
      mockMakeADraft.mockRejectedValue(new DraftRefused("Couldn't make the draft: Claude could not draft it.", 502, true));
      const user = await pressed({ mailboxes: [CLAUDE] });

      await user.click(await screen.findByRole('button', { name: 'Draft with Claude' }));

      expect(await screen.findByText(/is back as it was\. Couldn't make the draft: Claude could not draft it\./)).toBeInTheDocument();
      expect(opened.close).toHaveBeenCalled();
    });

    it('asks nothing where the mailbox has no Claude to write the draft: no key, or the guest account', async () => {
      await pressed({ mailboxes: [{ ...CLAUDE, claudeDrafts: false }] });

      expect(screen.queryByRole('dialog')).toBeNull();
      expect(window.open).toHaveBeenCalledWith('', '_blank');
      await waitFor(() => expect(mockMakeADraft).toHaveBeenCalledTimes(1));
      expect(mockMakeADraft.mock.calls[0]![2]).not.toHaveProperty('withClaude');
    });

    it('asks nothing on Reply… where a draft is already started, opening it as before', async () => {
      await pressed({ mailboxes: [CLAUDE], conversation: { ...FOLLOWED, itemId: 'item-box', draftStarted: true } }, 'Reply…');

      expect(screen.queryByRole('dialog')).toBeNull();
      expect(window.open).toHaveBeenCalledWith('', '_blank');
      await waitFor(() => expect(mockMakeADraft).toHaveBeenCalledTimes(1));
      expect(mockMakeADraft.mock.calls[0]![2]).not.toHaveProperty('withClaude');
    });

    it('asks again on Reply… where Claude’s own draft is live, so Claude can write it again (issue 1732)', async () => {
      const user = await pressed({ mailboxes: [CLAUDE], conversation: { ...FOLLOWED, itemId: 'item-box', draftStarted: true, claudeDrafted: true } }, 'Reply…');

      expect(await screen.findByRole('textbox', { name: QUESTION })).toBeInTheDocument();
      expect(window.open).not.toHaveBeenCalled();
      await user.click(screen.getByRole('button', { name: 'Draft with Claude' }));
      await waitFor(() => expect(mockMakeADraft).toHaveBeenCalledWith('ws-work', 'item-box', expect.objectContaining({ withClaude: true })));
    });

    it('asks on Reply… in a followed conversation with no draft started', async () => {
      await pressed({ mailboxes: [CLAUDE], conversation: { ...FOLLOWED, itemId: 'item-box' } }, 'Reply…');

      expect(await screen.findByRole('textbox', { name: QUESTION })).toBeInTheDocument();
      expect(mockMakeADraft).not.toHaveBeenCalled();
    });
  });
});

describe('Whiteboard', () => {
  describe('an Item’s thumbnail is drawn on its whiteboard cards and nowhere else', () => {
    it('draws no picture on a Panel row, though the Item has a thumbnail', () => {
      aRow({ item: anItem({ thumbnailAttachmentId: '0190d1a0-0000-7000-8000-00000000000a' }) });
      expect(document.querySelector('img')).toBeNull();
    });
  });
});

describe('Panels', () => {
  /**
   * jsdom lays nothing out, so what is proved here is the rule the browser
   * applies: on a board card the title may be cut short but not squeezed away,
   * and the deadline pill beside it gives way first; a list row keeps its pill
   * whole. That a narrow column then draws it
   * (tests/e2e/board-card.test.ts) is the browser walk's.
   */
  describe('a board card shows its title whatever the column’s width', () => {
    afterEach(() => {
      vi.useRealTimers();
      vi.unstubAllGlobals();
    });

    it.each([
      { situation: 'a long title, overdue, with a stage and a priority, on a desk', title: 'A very long card title that cannot possibly fit beside its badges in a narrow column', screen: A_DESK, pill: '2 days late' },
      { situation: 'a short title, overdue, on a desk', title: 'Ring Anna', screen: A_DESK, pill: '2 days late' },
      { situation: 'a title on a phone-width board', title: 'A very long card title that cannot possibly fit beside its badges in a narrow column', screen: A_PHONE, pill: null },
    ])('draws $situation with its title cut short rather than away', ({ title, screen: shown, pill }) => {
      vi.useFakeTimers();
      vi.setSystemTime(new Date('2026-09-17T12:00:00'));
      onAScreen(shown);
      aRow({ item: anItem({ title, dueDate: '2026-09-15', priority: 'high', startedAt: '2026-09-10T09:00:00.000Z' }), extra: { card: true } });

      const drawn = screen.getByText(title);
      // Cut short with an ellipsis, and never below a few letters.
      expect(drawn.className).toContain('truncate');
      expect(drawn.className).toContain('min-w-12');
      // The due word beside it is kept whole; the title is what gives way.
      if (pill) expect(screen.getByText(pill).className).toContain('shrink-0');
    });
  });

  describe('a list row keeps its due word whole', () => {
    afterEach(() => {
      vi.useRealTimers();
      vi.unstubAllGlobals();
    });

    it('keeps the due word of a list row whole, never shrunk', () => {
      vi.useFakeTimers();
      vi.setSystemTime(new Date('2026-09-17T12:00:00'));
      onAScreen(A_DESK);
      aRow({ item: anItem({ dueDate: '2026-09-15' }) });

      expect(screen.getByText('2 days late').className).toContain('shrink-0');
    });
  });
});

/**
 * "Item categories: an Item can't be given a category" (issue 1997): a row or a card wears its category as a label,
 * and sets it from the form's chip rather than from its menu. What the picker suggests is
 * tests/unit/categories.test.ts; that the change is drawn at once is tests/unit/drawnAhead.test.ts.
 */
describe('Item editing', () => {
  describe('the row’s and the card’s menu has no Category…; the category is set on the form', () => {
    it.each([
      { situation: 'a row', extra: {} },
      { situation: 'a board card', extra: { card: true } },
    ])(' offers no Category…', async ({ extra }) => {
      const user = userEvent.setup();
      aRow({ extra });

      await user.click(screen.getByRole('button', { name: 'Item actions' }));
      await screen.findAllByRole('menuitem');

      expect(screen.queryByRole('menuitem', { name: 'Category…' })).toBeNull();
    });
  });

  describe('a row or card shows its category as a label', () => {
    it.each([
      { situation: 'a row with Natuur', category: 'Natuur', extra: {}, label: true },
      { situation: 'a board card with Natuur', category: 'Natuur', extra: { card: true }, label: true },
      { situation: 'a row with none', category: null, extra: {}, label: false },
      { situation: 'a board card with none', category: null, extra: { card: true }, label: false },
    ])('$situation: label $label', ({ category, extra, label }) => {
      aRow({ item: anItem({ category }), extra });

      if (label) expect(screen.getByTitle('Category: Natuur')).toHaveTextContent('Natuur');
      else expect(screen.queryByTitle(/^Category:/)).toBeNull();
    });
  });
});

/**
 * F1: "Item colour: an Item can't carry a mark of your own" (issue 2152). What a row draws from the Item it is given, and
 * what its menu sends; that it is drawn before the server answers is tests/unit/drawnAhead.test.ts.
 */
describe('Item editing', () => {
  describe('a colour is drawn as a stripe down the row’s left edge, and nothing else about the row changes', () => {
    const stripe = () => screen.getByRole('listitem').querySelector('[data-item-colour]');

    it.each([
      { situation: 'a green row at a desk', width: A_DESK, extra: {} },
      { situation: 'a green row on a phone', width: A_PHONE, extra: {} },
      { situation: 'a green board card', width: A_DESK, extra: { card: true } },
    ])('$situation: a green stripe, no tint and no dot', ({ width, extra }) => {
      onAScreen(width);
      aRow({ item: anItem({ colour: 'green' }), extra });

      expect(stripe()).toHaveStyle({ background: 'var(--color-cat-green)' });
      expect(stripe()).toHaveClass('w-[3px]', 'left-0.5');
      // Not tinted, and no dot: the only coloured thing is the stripe.
      expect(screen.getByRole('listitem').outerHTML.match(/--color-cat-green/g)).toHaveLength(1);
      expect(screen.getByRole('listitem').className).not.toMatch(/tint|cat-green/);
    });

    it('draws no stripe for a row with none, and keeps the title where it was', () => {
      aRow({ item: anItem({ colour: null }) });

      expect(stripe()).toBeNull();
      expect(screen.getByText('Make appointment with Novy')).toBeVisible();
    });

    it('draws the stripe over a picked row’s fill', () => {
      aRow({
        item: anItem({ colour: 'green' }),
        selecting: { picked: true, revealed: true, held: true, onPickAlone: () => {}, onPick: () => {}, onEndSelection: () => {} },
      });

      expect(screen.getByRole('listitem')).toHaveClass('row-picked');
      expect(stripe()).not.toBeNull();
    });
  });

  describe('Colour ▸ in the row’s menu sets it, after Status', () => {
    const openColour = async (user: ReturnType<typeof userEvent.setup>, menuIsOpen = false) => {
      if (!menuIsOpen) await user.click(screen.getByLabelText('Item actions'));
      (await screen.findByRole('menuitem', { name: /^Colour/ })).focus();
      await user.keyboard('{ArrowRight}');
      await screen.findByRole('menuitemradio', { name: 'Green' });
    };

    it('reads None on an uncoloured row, and offers the eight swatches and None, with None ticked', async () => {
      const user = userEvent.setup();
      aRow();

      await user.click(screen.getByLabelText('Item actions'));
      expect(await screen.findByRole('menuitem', { name: /^Colour/ })).toHaveTextContent('None');
      await openColour(user, true);

      const swatches = ['Slate', 'Teal', 'Green', 'Amber', 'Rose', 'Violet', 'Sky', 'Grey'];
      expect(screen.getAllByRole('menuitemradio').map((one) => one.getAttribute('aria-label') ?? one.textContent)).toEqual([...swatches, 'None✓']);
      expect(screen.getByRole('menuitemradio', { name: /^None/ })).toHaveAttribute('aria-checked', 'true');
    });

    it('shows a dot of the colour on the line of a coloured row, and marks that colour', async () => {
      const user = userEvent.setup();
      aRow({ item: anItem({ colour: 'green' }) });

      await user.click(screen.getByLabelText('Item actions'));
      const line = await screen.findByRole('menuitem', { name: /^Colour/ });
      expect(line).not.toHaveTextContent('None');
      expect(line.querySelector('span[style*="--color-cat-green"]')).not.toBeNull();
      await openColour(user, true);
      expect(screen.getByRole('menuitemradio', { name: 'Green' })).toHaveAttribute('aria-checked', 'true');
      expect(screen.getByRole('menuitemradio', { name: 'Rose' })).toHaveAttribute('aria-checked', 'false');
    });

    it('is the line right after Status', async () => {
      const user = userEvent.setup();
      aRow();

      await user.click(screen.getByLabelText('Item actions'));
      const lines = (await screen.findAllByRole('menuitem')).map((one) => /^(Status|Colour)/.exec(one.textContent ?? '')?.[1]).filter(Boolean);

      expect(lines).toEqual(['Status', 'Colour']);
    });

    it('sends one change when a swatch is chosen, and none on the undo bar', async () => {
      const user = userEvent.setup();
      const { send, mutate } = aRow();

      await openColour(user);
      await user.click(screen.getByRole('menuitemradio', { name: 'Green' }));

      expect(mutate).not.toHaveBeenCalled();
      expect(send).toHaveBeenCalledTimes(1);
      expect(send).toHaveBeenCalledWith({ name: 'set_item_colour', payload: expect.objectContaining({ itemId: 'item-1', workspaceId: 'ws-work', colour: 'green' }) });
      expect(screen.queryByRole('button', { name: 'Undo' })).toBeNull();
    });

    it('sends null for None', async () => {
      const user = userEvent.setup();
      const { send } = aRow({ item: anItem({ colour: 'rose' }) });

      await openColour(user);
      await user.click(screen.getByRole('menuitemradio', { name: /^None/ }));

      expect(send).toHaveBeenCalledWith({ name: 'set_item_colour', payload: expect.objectContaining({ colour: null }) });
    });

    it('says why in the undo bar where the server refuses it', async () => {
      const user = userEvent.setup();
      const { send } = aRow();
      send.mockRejectedValueOnce(new Error('That item is locked.'));

      await openColour(user);
      await user.click(screen.getByRole('menuitemradio', { name: 'Green' }));

      expect(await screen.findByText(/kept its colour/)).toBeVisible();
    });
  });
});
