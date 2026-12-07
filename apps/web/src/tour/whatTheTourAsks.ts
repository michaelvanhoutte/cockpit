import { weekdayDayLabel } from '../dateFormat';
import { CORE_GUIDE, filingsThatFile, isChatSource, itemsInTheInbox, type GuideHow, type SettledGuide, type WorkspaceSnapshot } from '@cockpit/shared';

/**
 * The core tour on a computer ("Getting started: a new account on a computer is
 * left to read the written guide…", issue 2192): what each step asks, how it
 * can tell the person has done it, and what the tour remembers between visits.
 *
 * **Everything here is a question put to the Workspace the tab holds**, never
 * to the screen itself where a number or a branch can answer it, so each
 * step's check is tested on a copy and a clock (`tests/unit/tour/theTour.test.ts`).
 * What only the page can say (a window open, a group of mail drawn) arrives as
 * `Screen`, and `Tour.tsx` reads it off the page. The look and the placement
 * are `Tour.tsx`'s, reproduced from the approved proof of concept
 * (branch `poc/tour-walkthrough`).
 */

export type Snap = WorkspaceSnapshot;
type ItemOf = Snap['items'][number];

/** How long the reading and a filing are given before the tour asks the person to do it by hand. */
export const READ_WAIT_MS = 20_000;
/** How long the tour waits for mail to arrive before it moves on. */
export const MAIL_WAIT_MS = 30_000;

/** What only the page can say: a window the person opened, and what the Inbox has drawn. */
export interface Screen {
  settingsOpen: boolean;
  /** The Inbox has drawn a group of mail Cockpit proposes for a Panel. */
  groupShown: boolean;
  inInbox: (itemId: string) => boolean;
}

/** What the tour has noticed of what the person made. Kept across leaving the page (`TourMemory`). */
export interface Ctx {
  baseItems: Set<string>;
  basePanels: Set<string>;
  newItemId: string | null;
  secondItemId: string | null;
  /** Notes written before the second one was asked for: the person's own, never the one that files itself. */
  ignored: string[];
  newPanelId: string | null;
  panelName: string;
  /** When the current step opened, for the waits. */
  since: number;
  readTimedOut: boolean;
  /** A Panel other than the one made in the tour, for *Also show on…*. */
  otherPanelName: string;
  /** Mail that arrived during the tour, and when the first did. */
  mailIds: string[];
  mailSince: number | null;
  settingsSeen: boolean;
  skipMail: boolean;
  noMail: boolean;
}

export const freshCtx = (now: number): Ctx => ({
  baseItems: new Set(),
  basePanels: new Set(),
  newItemId: null,
  secondItemId: null,
  ignored: [],
  newPanelId: null,
  panelName: 'Home',
  since: now,
  readTimedOut: false,
  otherPanelName: 'Panel 1',
  mailIds: [],
  mailSince: null,
  settingsSeen: false,
  skipMail: false,
  noMail: false,
});

/** Everything a step reads to say what it shows. */
export interface Look {
  ctx: Ctx;
  snap: Snap | undefined;
  now: number;
  screen: Screen;
}

export interface Step {
  name: StepName;
  /** CSS selector of what the bubble points at, `text:<label>` for a button by its words; null centres it. */
  at: (look: Look) => string | null;
  title: string;
  icon: string;
  body: (look: Look) => string;
  /**
   * What the person does now, on its own line. `open`: the window this step has you open is open, so the words say only
   * what is left to do in it.
   */
  action?: (look: Look, open?: boolean) => string | null;
  /** Words on the ring around what it points at, where a step has you touch two things ("Drag this"). */
  atLabel?: (look: Look) => string | undefined;
  alsoLabel?: (look: Look) => string | undefined;
  /** A second thing the step has you touch (where you drop, say): ringed too, and never covered by the bubble. */
  also?: (look: Look) => string | null;
  /** True once the person has done it; absent means a Next button. */
  done?: (look: Look) => boolean;
  /** Passed over when true. */
  skip?: (look: Look) => boolean;
  /** A button that opens Settings › Connections, with *Not now* beside it. */
  cta?: string;
}

export const STEP_NAMES = ['welcome', 'panel', 'capture', 'reading', 'sense', 'where', 'also', 'mail', 'sorted', 'end'] as const;
export type StepName = (typeof STEP_NAMES)[number];

/** The Inbox as the tour reads it: what is there and not filed. */
export function inbox(snap: Snap) {
  return itemsInTheInbox(snap.items, filingsThatFile(snap.filings, snap.panels), snap.children);
}

export function rowOf(id: string | null) {
  return id ? `li[data-item-row][data-item-id="${id}"]` : null;
}

const PRIORITY: Record<string, string> = { high: 'High', low: 'Low', medium: 'Medium' };

/** What Cockpit's reading made of a note, in words. */
export function whatItRead(item: ItemOf | undefined): string {
  if (!item) return '';
  const lines = [`Title: “${item.title}”`];
  if (item.nextAction) lines.push(`Next action: “${item.nextAction}”`);
  if (item.dueDate) lines.push(`Due: ${weekdayDayLabel(item.dueDate)}`);
  if (item.priority) lines.push(`Priority: ${PRIORITY[item.priority] ?? item.priority}`);
  return lines.join('\n');
}

/** The reading is slow: the step has waited longer than the reading is given. */
const slow = ({ ctx, now }: Look) => now - ctx.since > READ_WAIT_MS;
const mailSlow = ({ ctx, now }: Look) => now - (ctx.mailSince ?? now) > READ_WAIT_MS;

export const CORE: Step[] = [
  {
    name: 'welcome',
    at: () => null,
    title: 'Welcome to Cockpit',
    icon: '👋',
    body: () =>
      'A reply you owe is in your mail. Something you promised is in a chat. An idea is only in your head. Nothing shows them together, so something slips.\n\nCockpit puts them in one list and sorts each one for you. Let’s try it with a practice note, then your mail: three minutes.',
  },
  {
    name: 'panel',
    at: () => 'text:+ Panel',
    title: 'Make a place for things',
    icon: '🗂️',
    body: () => 'A Panel is a box on your dashboard for one kind of thing: home, a project, what you’re waiting on.',
    action: (_look, open) => (open ? 'Call it Home and press Add.' : 'Press + Panel and call it Home.'),
    done: ({ snap, ctx }) => Boolean(snap?.panels.some((panel) => !ctx.basePanels.has(panel.id) && panel.kind === 'items')),
  },
  {
    name: 'capture',
    at: () => '[data-shortcut-tip="capture"]',
    title: 'Capture a note',
    icon: '✍️',
    body: () => 'Write it the way you’d text yourself: short, abbreviated, with a day in it. Don’t tidy it up.',
    action: (_look, open) =>
      `${open ? 'Type' : 'Press C, type'} something like “dinner w steven fri, confirm, urgent” and press Ctrl+Enter.`,
    // Mail that arrives meanwhile is no note of the person's own.
    done: ({ ctx }) => ctx.newItemId !== null,
  },
  {
    name: 'reading',
    at: ({ ctx }) => rowOf(ctx.newItemId) ?? '.well-inbox',
    title: 'Cockpit is reading it',
    icon: '✨',
    body: () => 'Keep an eye on this row. Cockpit reads what you wrote and rewrites it so it still makes sense in two weeks.',
    done: (look) => {
      const { ctx, snap } = look;
      if (snap?.items.find((it) => it.id === ctx.newItemId)?.textsProposedAt) return true;
      if (slow(look)) {
        ctx.readTimedOut = true;
        return true;
      }
      return false;
    },
  },
  {
    name: 'sense',
    at: ({ ctx }) => rowOf(ctx.newItemId),
    title: 'It makes sense of it',
    icon: '💡',
    body: ({ ctx, snap }) =>
      ctx.readTimedOut
        ? 'The reading is taking longer than usual. The row updates by itself when it lands: a clear title, the next step, the day and the priority you mentioned.'
        : `${whatItRead(snap?.items.find((it) => it.id === ctx.newItemId))}\n\nIt only uses what you wrote: it never makes up a date or a step.`,
  },
  {
    name: 'where',
    at: ({ ctx }) => (ctx.secondItemId ? rowOf(ctx.secondItemId) : '[data-shortcut-tip="capture"]'),
    title: 'Tell it where it goes',
    icon: '📍',
    body: (look) =>
      !look.ctx.secondItemId
        ? 'Say where a note belongs and Cockpit files it there, without you dragging anything.'
        : slow(look)
          ? 'The reading is taking longer than usual, so it hasn’t moved yet.'
          : `Watch it leave the Inbox for ${look.ctx.panelName}.`,
    action: (look) =>
      !look.ctx.secondItemId
        ? `Capture another and end it with “for ${look.ctx.panelName}”. For example: “buy present for anna before the 12th for ${look.ctx.panelName}”.`
        : slow(look)
          ? `Drag it onto ${look.ctx.panelName} yourself.`
          : null,
    // Once you are told to drag it yourself, where it goes is marked too.
    also: (look) => (look.ctx.secondItemId && slow(look) ? `[data-panel-cell="${look.ctx.newPanelId}"]` : null),
    atLabel: (look) => (look.ctx.secondItemId && slow(look) ? 'Drag this' : undefined),
    alsoLabel: () => 'Drop it here',
    done: ({ snap, ctx }) =>
      Boolean(
        snap?.filings.some(
          (filing) => filing.panelId === ctx.newPanelId && !ctx.baseItems.has(filing.itemId) && filing.itemId === ctx.secondItemId,
        ),
      ),
  },
  {
    name: 'also',
    at: ({ ctx }) => (ctx.secondItemId ? `[data-panel-cell="${ctx.newPanelId}"] ${rowOf(ctx.secondItemId)}` : null),
    title: 'One thing, two places',
    icon: '🪞',
    body: ({ ctx }) =>
      `A present for Anna belongs with ${ctx.panelName}, and maybe also with your birthday list. In Cockpit one item can sit on several Panels at once. It stays one item: finish it on one and it’s finished on all of them.`,
    action: ({ ctx }, open) =>
      open ? `Pick ${ctx.otherPanelName}.` : `Open its ⋮ menu, choose Place › Also show on…, and pick ${ctx.otherPanelName}.`,
    done: ({ snap, ctx }) =>
      Boolean(snap?.filings.some((filing) => filing.itemId === ctx.secondItemId && filing.panelId !== ctx.newPanelId)),
  },
  {
    name: 'mail',
    at: () => null,
    title: 'Now bring your mail in',
    icon: '📬',
    body: () =>
      'The mail you mean to deal with “later” is where things slip. Connect Gmail or Outlook, and every mail you star or label lands in this Inbox, read and sorted the same way as your notes.\n\nCockpit only sees the mail you mark. You can disconnect at any time.',
    cta: 'Connect Gmail or Outlook',
    done: ({ ctx, screen }) => ctx.skipMail || (ctx.settingsSeen && !screen.settingsOpen),
  },
  {
    name: 'sorted',
    skip: ({ ctx }) => ctx.skipMail,
    at: ({ ctx, screen }) =>
      (screen.groupShown ? 'group:' : null) ??
      (ctx.mailIds.length ? rowOf(ctx.mailIds.find((id) => screen.inInbox(id)) ?? null) : null) ??
      '.well-inbox',
    title: 'Sorted for you',
    icon: '🧭',
    body: (look) =>
      !look.ctx.mailIds.length
        ? 'Waiting for your mail to arrive. Only mail you have starred or labelled comes in.'
        : look.screen.groupShown
          ? 'Cockpit has read your mail and grouped it in the Inbox by the Panel each one belongs on. You check, and file a whole group at once.'
          : mailSlow(look)
            ? 'Your mail is in. Cockpit is still working out where it goes, so file this one yourself.'
            : 'Your mail is in. Cockpit is reading it to work out where each one goes.',
    action: (look) =>
      !look.ctx.mailIds.length
        ? null
        : look.screen.groupShown
          ? 'Press File all on a group.'
          : mailSlow(look)
            ? 'Drag it onto the Panel it belongs on.'
            : null,
    atLabel: (look) => (!look.screen.groupShown && look.ctx.mailIds.length && mailSlow(look) ? 'Drag this' : undefined),
    done: ({ snap, ctx, now }) => {
      if (snap?.filings.some((filing) => ctx.mailIds.includes(filing.itemId))) return true;
      // No mail after half a minute: the end says how it arrives, rather than holding the tour.
      if (!ctx.mailIds.length && now - ctx.since > MAIL_WAIT_MS) {
        ctx.noMail = true;
        return true;
      }
      return false;
    },
  },
  {
    name: 'end',
    at: () => null,
    title: 'That’s Cockpit',
    icon: '🎉',
    body: ({ ctx }) =>
      `You write things down in your own words, and your mail comes in by itself. Cockpit reads both and puts each one where it belongs. When something is handled, point at its row and press ✓.${
        ctx.skipMail || ctx.noMail
          ? '\n\nYour mail isn’t in yet. Connect it from the circle at the top right, then star or label a mail and it lands here.'
          : ''
      }\n\nI’ll take away the notes you practised with. Press ? at the bottom right to walk this again.`,
  },
];

export const stepAt = (name: StepName): number => STEP_NAMES.indexOf(name);

/** Whether an Item came in as mail: from a source that is not a note, a save over MCP, a web page or a chat. */
function isMail(item: ItemOf): boolean {
  return item.source !== 'internal' && item.source !== 'mcp' && item.source !== 'web' && !isChatSource(item.source);
}

/**
 * Notices what the person made, and moves nothing: the new Panel, the notes
 * they wrote, the mail that arrived, a window of Settings opened. Called on every
 * look, so what a step then asks has been noticed first.
 */
export function notice(snap: Snap, ctx: Ctx, step: StepName, now: number, screen: Screen): void {
  const panel = snap.panels.find((p) => !ctx.basePanels.has(p.id) && p.kind === 'items');
  if (panel) {
    ctx.newPanelId ??= panel.id;
    if (panel.id === ctx.newPanelId) ctx.panelName = panel.name;
  }
  const other = snap.panels.find((p) => p.kind === 'items' && p.id !== ctx.newPanelId && p.name !== 'Getting started');
  if (other) ctx.otherPanelName = other.name;
  const isNew = (item: ItemOf) => !ctx.baseItems.has(item.id);
  for (const item of snap.items) {
    // Mail is not a note the person wrote: it is told apart by where it came from. A note Claude saved over MCP, a clipped
    // web page and a chat message are neither.
    if (isNew(item) && isMail(item) && !ctx.mailIds.includes(item.id)) {
      ctx.mailIds.push(item.id);
      ctx.mailSince ??= now;
    }
  }
  if (screen.settingsOpen) ctx.settingsSeen = true;
  const made = snap.items.filter(
    (item) => isNew(item) && item.source === 'internal' && !ctx.ignored.includes(item.id),
  );
  const first = made.find((item) => item.id !== ctx.secondItemId);
  if (first && !ctx.newItemId) ctx.newItemId = first.id;
  // The second note is the one written once the tour has asked for it; a note before that is the person's own.
  const second = made.find((item) => item.id !== ctx.newItemId);
  if (second && !ctx.secondItemId) {
    if (stepAt(step) >= stepAt('where')) {
      ctx.secondItemId = second.id;
      ctx.since = now;
    } else {
      for (const extra of made) if (extra.id !== ctx.newItemId) ctx.ignored.push(extra.id);
    }
  }
}

/** The step to be on after `from`, passing over a step that says it is passed. */
export function stepAfter(from: StepName, look: Look): StepName {
  let index = stepAt(from) + 1;
  while (index < CORE.length - 1 && CORE[index]!.skip?.(look)) index += 1;
  return STEP_NAMES[Math.min(index, CORE.length - 1)]!;
}

/** What the tour sends when it ends, and to whom: the practice notes it made, and the guide it settles. */
export function whatTheEndSends(ctx: Ctx, snap: Snap | undefined, how: Extract<GuideHow, 'finished' | 'skipped'>) {
  const practice = [ctx.newItemId, ctx.secondItemId].filter((id): id is string => Boolean(id));
  return {
    settle: { name: CORE_GUIDE as typeof CORE_GUIDE, how },
    dismiss: practice.filter((id) => snap?.items.some((item) => item.id === id)),
  };
}

// Where the tour starts, and what it remembers ------------------------------------------------------------------------

/**
 * Whether the core tour starts by itself on a Workspace just opened ("Getting
 * started…", issue 2192).
 *
 * **Never on a copy that does not say**: one saved by a release before the
 * account carried its guides knows nothing either way, and reading that as
 * "settled nothing" would start a tour on an account that already had one. The
 * shared guest account settles nothing on the server, so it is asked what this
 * browser remembers.
 */
export function startsByItself(input: {
  guides: SettledGuide[] | undefined;
  guest: boolean;
  rememberedHere: boolean;
  /** This device holds a finish or skip the server has not been told of (`pendingSettle`): settled, as far as this device goes. */
  settlePending?: boolean;
}): boolean {
  if (input.guest) return !input.rememberedHere;
  if (!input.guides || input.settlePending) return false;
  return !input.guides.some((guide) => guide.name === CORE_GUIDE);
}

/**
 * Whether a tour just started by itself closes because its account settled the
 * core guide meanwhile, in another tab: only while it is still at Welcome,
 * since a person past it is mid-way through and goes on to the end. A tour
 * offered again from ? never closes: the account has settled it, which is why
 * it is offered.
 */
export function closesAtWelcome(input: { step: StepName; replayed: boolean; guides: SettledGuide[] | undefined }): boolean {
  return (
    input.step === 'welcome' && !input.replayed && Boolean(input.guides?.some((guide) => guide.name === CORE_GUIDE))
  );
}

/** What is saved in the tab's session storage, by step name so a release that moves or removes a step is read as lost. */
interface Saved {
  /** The Workspace the tour was walked on: what it noticed there means nothing on another. */
  workspaceId: string;
  step: string;
  replayed: boolean;
  ctx: Omit<Ctx, 'baseItems' | 'basePanels'> & { baseItems: string[]; basePanels: string[] };
}

const sessionKey = (account: string) => `cockpit-tour:${account}`;
const guestKey = 'cockpit-tour-guest';

/** The part of a browser's storage the tour uses, so a test brings its own. */
export type Memory = Pick<Storage, 'getItem' | 'setItem' | 'removeItem'>;

export interface Position {
  step: StepName;
  replayed: boolean;
  ctx: Ctx;
}

/**
 * Where this tab left the tour on this Workspace, or null: nothing saved, or saved on another Workspace, whose items and
 * Panels this one does not hold. A step that no longer exists starts again at Welcome.
 */
export function savedPosition(session: Memory, account: string, workspaceId: string, now: number): Position | null {
  try {
    const raw = session.getItem(sessionKey(account));
    if (!raw) return null;
    const saved = JSON.parse(raw) as Saved;
    if (saved.workspaceId !== workspaceId) return null;
    const step = STEP_NAMES.find((name) => name === saved.step);
    const ctx: Ctx = {
      ...freshCtx(now),
      ...saved.ctx,
      baseItems: new Set(saved.ctx.baseItems),
      basePanels: new Set(saved.ctx.basePanels),
      since: now,
    };
    return step ? { step, replayed: Boolean(saved.replayed), ctx } : { step: 'welcome', replayed: Boolean(saved.replayed), ctx: freshCtx(now) };
  } catch {
    return null;
  }
}

export function savePosition(session: Memory, account: string, workspaceId: string, position: Position): void {
  const { ctx } = position;
  const saved: Saved = {
    workspaceId,
    step: position.step,
    replayed: position.replayed,
    ctx: { ...ctx, baseItems: [...ctx.baseItems], basePanels: [...ctx.basePanels] },
  };
  try {
    session.setItem(sessionKey(account), JSON.stringify(saved));
  } catch {
    // Full or refused: the tour then restarts at Welcome after a trip out, which is what no memory gives.
  }
}

export function forgetPosition(session: Memory, account: string): void {
  try {
    session.removeItem(sessionKey(account));
  } catch {
    // Nothing kept, nothing to forget.
  }
}

/** What the shared guest account remembers in this browser: whether the core tour was finished or skipped here. */
export function guestRemembers(local: Memory): boolean {
  try {
    return local.getItem(guestKey) !== null;
  } catch {
    return false;
  }
}

export function guestRemember(local: Memory, how: GuideHow): void {
  try {
    local.setItem(guestKey, how);
  } catch {
    // Not kept: the tour is offered again in this browser, which costs a tour.
  }
}

/**
 * What a signed-in account's finish or skip leaves on this device until the server has it, so a tour ended offline (changes
 * are refused there, and no write queue outlives the tab) does not come back on the next open. Kept before the settle is
 * sent; cleared once a snapshot carries the core row. The practice-note dismissals are not kept: one that failed offline is
 * not retried.
 */
export interface PendingSettle {
  how: Extract<GuideHow, 'finished' | 'skipped'>;
  at: string;
}

const settleKey = (account: string) => `cockpit-tour-settle:${account}`;

export function pendingSettle(local: Memory, account: string): PendingSettle | null {
  try {
    const raw = local.getItem(settleKey(account));
    if (!raw) return null;
    const kept = JSON.parse(raw) as Partial<PendingSettle>;
    return (kept.how === 'finished' || kept.how === 'skipped') && typeof kept.at === 'string' ? { how: kept.how, at: kept.at } : null;
  } catch {
    return null;
  }
}

export function keepPendingSettle(local: Memory, account: string, pending: PendingSettle): void {
  try {
    local.setItem(settleKey(account), JSON.stringify(pending));
  } catch {
    // Not kept: an offline finish brings the tour back once, which costs a tour.
  }
}

export function clearPendingSettle(local: Memory, account: string): void {
  try {
    local.removeItem(settleKey(account));
  } catch {
    // Nothing kept, nothing to clear.
  }
}

/**
 * What a copy of the account asks of the held marker: `clear` where it carries the core row, `send` the marker's `how`
 * where it says nothing of core and the app is online, else nothing.
 */
export function whatTheMarkerAsks(input: {
  guides: SettledGuide[] | undefined;
  pending: PendingSettle | null;
  offline: boolean;
}): 'clear' | 'send' | null {
  if (!input.guides || !input.pending) return null;
  if (input.guides.some((guide) => guide.name === CORE_GUIDE)) return 'clear';
  return input.offline ? null : 'send';
}
