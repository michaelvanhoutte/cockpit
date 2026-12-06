// POC: a learn-by-doing tour. Throwaway - no tests, no docs.
import { useEffect, useLayoutEffect, useMemo, useRef, useState, type CSSProperties } from 'react';
import { filingsThatFile, itemsInTheInbox, uuidv7 } from '@cockpit/shared';
import { useSnapshot } from '../api/useSnapshot';
import { useSendCommand } from '../api/queries';
import { forgetWhatJustHappened } from '../undo';

export type Snap = NonNullable<ReturnType<typeof useSnapshot>['data']>;
type ItemOf = Snap['items'][number];

interface Step {
  /** CSS selector of what the bubble points at, `text:<label>` for a button by its words; null centres it. */
  at: (ctx: Ctx) => string | null;
  title: string;
  icon: string;
  body: (ctx: Ctx, snap: Snap | undefined) => string;
  /** What the person does now, shown on its own line. */
  /** `open`: the window this step has you open is open, so the words say only what is left to do in it. */
  action?: (ctx: Ctx, open?: boolean) => string | null;
  /** Words on the ring around what it points at, where a step has you touch two things ("Drag this"). */
  atLabel?: (ctx: Ctx) => string | undefined;
  alsoLabel?: (ctx: Ctx) => string | undefined;
  /** A second thing the step has you touch (where you drop, say): ringed too, and never covered by the bubble. */
  also?: (ctx: Ctx) => string | null;
  /** Shown in the top-right corner above an open window, instead of beside what it points at. */
  corner?: boolean;
  /** True once the person has done it; absent means a Next button. */
  done?: (snap: Snap, ctx: Ctx) => boolean;
  /** Passed over when true. */
  skip?: (ctx: Ctx) => boolean;
  /** A button that opens Settings › Connections, with Not now beside it. */
  cta?: string;
}

interface Ctx {
  baseItems: Set<string>;
  basePanels: Set<string>;
  newItemId: string | null;
  secondItemId: string | null;
  newPanelId: string | null;
  panelName: string;
  practice: string[];
  /** When the current step opened, for the reading's timeout. */
  since: number;
  readTimedOut: boolean;
  seen?: boolean;
  /** A Panel other than the one made in the tour, for Also show on…. */
  otherPanelName: string;
  /** Mail that arrived during the tour, and when the first did. */
  mailIds: string[];
  mailSince: number | null;
  settingsSeen: boolean;
  skipMail: boolean;
  noMail?: boolean;
}

export const READ_WAIT_MS = 20_000;

/** The strip at the foot of the screen where Cockpit shows its Undo bar, which a bubble keeps clear of. */
const UNDO_BAR = 80;

/** Two notes about one thing, each knowing something the other doesn't. */
const PRACTICE = [
  {
    title: 'Find a venue for the team day',
    description: 'We’re 20 people, budget €500. It needs a projector.',
  },
  {
    title: 'Book the venue near the station',
    description: 'Thursday 14 March, from 9:00. Ask Sofie for the invoice address.',
  },
] as const;

/** The opened Item form showing this title, docked or centred. */
function formShowing(title: string): Element | null {
  return (
    [...document.querySelectorAll('[data-docked-form], [role="dialog"]')].find((el) => el.textContent?.includes(title)) ??
    null
  );
}

export function inbox(snap: Snap) {
  return itemsInTheInbox(snap.items, filingsThatFile(snap.filings, snap.panels), snap.children);
}

function closeCapture() {
  window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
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
  if (item.dueDate)
    lines.push(`Due: ${new Date(item.dueDate).toLocaleDateString(undefined, { weekday: 'short', day: 'numeric', month: 'short' })}`);
  if (item.priority) lines.push(`Priority: ${PRIORITY[item.priority] ?? item.priority}`);
  return lines.join('\n');
}

const CORE: Step[] = [
  {
    at: () => null,
    title: 'Welcome to Cockpit', icon: '👋',
    body: () =>
      'A reply you owe is in your mail. Something you promised is in a chat. An idea is only in your head. Nothing shows them together, so something slips.\n\nCockpit puts them in one list and sorts each one for you. Let’s try it with one thing on your mind, then your mail: three minutes.',
  },
  {
    at: () => 'text:+ Panel',
    title: 'Make a place for things', icon: '🗂️',
    body: () => 'A Panel is a box on your dashboard for one kind of thing: home, a project, what you’re waiting on.',
    action: (_ctx, open) => (open ? 'Call it Home and press Add.' : 'Press + Panel and call it Home.'),
    done: (snap, ctx) => snap.panels.some((panel) => !ctx.basePanels.has(panel.id) && panel.kind === 'items'),
  },
  {
    at: () => '[data-shortcut-tip="capture"]',
    title: 'Capture a note', icon: '✍️',
    body: () => 'Write it the way you’d text yourself: short, abbreviated, with a day in it. Don’t tidy it up.',
    action: (_ctx, open) =>
      `${open ? 'Type' : 'Press C, type'} something like “dinner w steven fri, confirm, urgent” and press Ctrl+Enter.`,
    done: (snap, ctx) => inbox(snap).some((item) => !ctx.baseItems.has(item.id)),
  },
  {
    at: (ctx) => rowOf(ctx.newItemId) ?? '.well-inbox',
    title: 'Cockpit is reading it', icon: '✨',
    body: () => 'Keep an eye on this row. Cockpit reads what you wrote and rewrites it so it still makes sense in two weeks.',
    done: (snap, ctx) => {
      const item = snap.items.find((it) => it.id === ctx.newItemId);
      if (item?.textsProposedAt) return true;
      if (Date.now() - ctx.since > READ_WAIT_MS) {
        ctx.readTimedOut = true;
        return true;
      }
      return false;
    },
  },
  {
    at: (ctx) => rowOf(ctx.newItemId),
    title: 'It makes sense of it', icon: '💡',
    body: (ctx, snap) =>
      ctx.readTimedOut
        ? 'The reading is taking longer than usual. The row updates by itself when it lands: a clear title, the next step, the day and the priority you mentioned.'
        : `${whatItRead(snap?.items.find((it) => it.id === ctx.newItemId))}\n\nIt only uses what you wrote: it never makes up a date or a step.`,
  },
  {
    at: (ctx) => (ctx.secondItemId ? rowOf(ctx.secondItemId) : '[data-shortcut-tip="capture"]'),
    title: 'Tell it where it goes', icon: '📍',
    body: (ctx) =>
      !ctx.secondItemId
        ? `Say where a note belongs and Cockpit files it there, without you dragging anything.`
        : Date.now() - ctx.since > READ_WAIT_MS
          ? `The reading is taking longer than usual, so it hasn’t moved yet.`
          : `Watch it leave the Inbox for ${ctx.panelName}.`,
    action: (ctx) =>
      !ctx.secondItemId
        ? `Capture another and end it with “for ${ctx.panelName}”. For example: “buy present for anna before the 12th for ${ctx.panelName}”.`
        : Date.now() - ctx.since > READ_WAIT_MS
          ? `Drag it onto ${ctx.panelName} yourself.`
          : null,
    // Once you are told to drag it yourself, where it goes is marked too.
    also: (ctx) =>
      ctx.secondItemId && Date.now() - ctx.since > READ_WAIT_MS ? `[data-panel-cell="${ctx.newPanelId}"]` : null,
    atLabel: (ctx) => (ctx.secondItemId && Date.now() - ctx.since > READ_WAIT_MS ? 'Drag this' : undefined),
    alsoLabel: () => 'Drop it here',
    done: (snap, ctx) =>
      snap.filings.some(
        (filing) => filing.panelId === ctx.newPanelId && !ctx.baseItems.has(filing.itemId) && filing.itemId !== ctx.newItemId,
      ),
  },
  {
    at: (ctx) => (ctx.secondItemId ? `[data-panel-cell="${ctx.newPanelId}"] ${rowOf(ctx.secondItemId)}` : null),
    title: 'One thing, two places', icon: '🪞',
    body: (ctx) =>
      `A present for Anna belongs with ${ctx.panelName}, and maybe also with your birthday list. In Cockpit one item can sit on several Panels at once. It stays one item: finish it on one and it’s finished on all of them.`,
    action: (ctx, open) =>
      open ? `Pick ${ctx.otherPanelName}.` : `Open its ⋮ menu, choose Place › Also show on…, and pick ${ctx.otherPanelName}.`,
    done: (snap, ctx) =>
      snap.filings.some((filing) => filing.itemId === ctx.secondItemId && filing.panelId !== ctx.newPanelId),
  },
  {
    at: () => null,
    title: 'Now bring your mail in', icon: '📬',
    body: () =>
      'The mail you mean to deal with “later” is where things slip. Connect Gmail or Outlook, and every mail you star or label lands in this Inbox, read and sorted the same way as your notes.\n\nCockpit only sees the mail you mark. You can disconnect at any time.',
    cta: 'Connect Gmail or Outlook',
    done: (_snap, ctx) => ctx.skipMail || (ctx.settingsSeen && !settingsOpen()),
  },
  {
    skip: (ctx) => ctx.skipMail,
    at: (ctx) =>
      groupHeader() ?? (ctx.mailIds.length ? rowOf(ctx.mailIds.find((id) => inInbox(id)) ?? null) : null) ?? '.well-inbox',
    title: 'Sorted for you', icon: '🧭',
    body: (ctx) =>
      !ctx.mailIds.length
        ? 'Waiting for your mail to arrive. Only mail you have starred or labelled comes in.'
        : groupHeader()
          ? 'Cockpit has read your mail and grouped it in the Inbox by the Panel each one belongs on. You check, and file a whole group at once.'
          : Date.now() - (ctx.mailSince ?? Date.now()) > READ_WAIT_MS
            ? 'Your mail is in. Cockpit is still working out where it goes, so file this one yourself.'
            : 'Your mail is in. Cockpit is reading it to work out where each one goes.',
    action: (ctx) =>
      !ctx.mailIds.length
        ? null
        : groupHeader()
          ? 'Press File all on a group.'
          : Date.now() - (ctx.mailSince ?? Date.now()) > READ_WAIT_MS
            ? 'Drag it onto the Panel it belongs on.'
            : null,
    atLabel: (ctx) => (!groupHeader() && ctx.mailIds.length && Date.now() - (ctx.mailSince ?? Date.now()) > READ_WAIT_MS ? 'Drag this' : undefined),
    done: (snap, ctx) => {
      if (snap.filings.some((filing) => ctx.mailIds.includes(filing.itemId))) return true;
      // No mail after half a minute: the end says how it arrives, rather than holding the tour.
      if (!ctx.mailIds.length && Date.now() - ctx.since > 30_000) {
        ctx.noMail = true;
        return true;
      }
      return false;
    },
  },
  {
    at: () => null,
    title: 'That’s Cockpit', icon: '🎉',
    body: (ctx) =>
      `You write things down in your own words, and your mail comes in by itself. Cockpit reads both and puts each one where it belongs. When something is handled, point at its row and press ✓.${
        ctx.skipMail || ctx.noMail
          ? '\n\nYour mail isn’t in yet. Connect it from the circle at the top right, then star or label a mail and it lands here.'
          : ''
      }\n\nI’ll take away the notes you practised with. Press ? at the bottom right to walk this again.`,
  },
];

function settingsOpen() {
  return document.querySelector('nav[aria-label="Settings"]') !== null;
}

/** The Inbox's first group of mail Cockpit proposes for one Panel ("→ Dashboard ▸ Home · 2"). */
function groupHeader(): string | null {
  const header = [...document.querySelectorAll('.well-inbox li > h4')].find((h) => h.textContent?.trim().startsWith('→'));
  return header ? 'group:' : null;
}

function inInbox(id: string) {
  return document.querySelector(`.well-inbox ${rowOf(id)}`) !== null;
}

const MERGE: Step[] = [
  {
    at: () => null,
    title: 'Merge: when two items are one thing', icon: '🔗',
    body: () =>
      'It happens all the time: you capture “find a venue” on Monday, and on Wednesday “book the venue near the station”. Or a mail arrives about something you already have.\n\nNow the facts are split over two items, and you have to remember to read both. Merging makes them one item that holds everything. One minute, on two practice items I’ll remove afterwards.',
  },
  {
    at: (ctx) => rowOf(ctx.practice[0] ?? null) ?? '.well-inbox',
    also: (ctx) => rowOf(ctx.practice[1] ?? null),
    title: 'Two items, half the story each', icon: '🧩',
    body: () =>
      `I’ve put two practice items in your Inbox. Each knows something the other doesn’t:\n\n“${PRACTICE[0].title}”\n   ${PRACTICE[0].description}\n\n“${PRACTICE[1].title}”\n   ${PRACTICE[1].description}`,
  },
  {
    at: (ctx) => rowOf(ctx.practice[1] ?? null) ?? '.well-inbox',
    also: (ctx) => rowOf(ctx.practice[0] ?? null),
    atLabel: () => 'Drag this',
    alsoLabel: () => 'Drop it here',
    title: 'Merge them', icon: '🔗',
    body: () => 'The one you drag is merged into the one you drop it on.',
    action: () => `Drag “${PRACTICE[1].title}” onto “${PRACTICE[0].title}”, hold it there a moment, let go, and choose Merge into.`,
    done: (snap, ctx) => {
      if (snap.items.some((item) => item.id === ctx.practice[1])) {
        ctx.seen = true;
        return false;
      }
      return Boolean(ctx.seen);
    },
  },
  {
    at: (ctx) => rowOf(ctx.practice[0] ?? null),
    title: 'One item now', icon: '✅',
    body: () => `“${PRACTICE[1].title}” is gone from your Inbox. Its words went into “${PRACTICE[0].title}”.`,
    action: () => 'Double-click it to open it and see.',
    done: () => formShowing(PRACTICE[0].title) !== null,
  },
  {
    at: () => 'form:' + PRACTICE[0].title,
    corner: true,
    title: 'Everything in one place', icon: '📋',
    body: () =>
      'Its description now holds both: the 20 people, the budget and the projector, then, under a heading with the other item’s name, the date, the station and the invoice address.',
    // An open item makes the rest of the page unclickable, this bubble included, so the step waits for it to close.
    action: () => 'Close it (Esc) when you’ve had a look.',
    done: () => formShowing(PRACTICE[0].title) === null,
  },
  {
    at: () => null,
    title: 'That’s merging', icon: '✅',
    body: () =>
      'Two notes became one item that knows everything. Files and child items move across too, and Undo puts both items back.\n\nYou can also merge from an item’s ⋮ › File… › Merge into an Item. I’ll take the practice item away when you close this.',
  },
];

export function find(selector: string | null): Element | null {
  if (!selector) return null;
  if (selector.startsWith('form:')) return formShowing(selector.slice(5));
  if (selector === 'group:')
    return [...document.querySelectorAll('.well-inbox li > h4')].find((h) => h.textContent?.trim().startsWith('→')) ?? null;
  if (selector.startsWith('text:')) {
    const label = selector.slice(5);
    return [...document.querySelectorAll('button')].find((b) => b.textContent?.trim() === label) ?? null;
  }
  return document.querySelector(selector);
}

export function useRect(selector: string | null) {
  const [rect, setRect] = useState<DOMRect | null>(null);
  useEffect(() => {
    if (!selector) {
      setRect(null);
      return;
    }
    const tick = () => setRect(find(selector)?.getBoundingClientRect() ?? null);
    tick();
    const id = window.setInterval(tick, 200);
    return () => window.clearInterval(id);
  }, [selector]);
  return rect;
}

const fresh = (): Ctx => ({
  baseItems: new Set(),
  basePanels: new Set(),
  newItemId: null,
  secondItemId: null,
  newPanelId: null,
  panelName: 'Home',
  practice: [],
  since: Date.now(),
  readTimedOut: false,
  otherPanelName: 'Panel 1',
  mailIds: [],
  mailSince: null,
  settingsSeen: false,
  skipMail: false,
});

export function Tour({
  workspaceId,
  account,
  openConnections,
}: {
  workspaceId: string;
  account: string;
  openConnections: () => void;
}) {
  const { data } = useSnapshot(workspaceId);
  const send = useSendCommand();
  // Where the tour is survives leaving the page: connecting mail goes to Google's or Microsoft's sign-in and back.
  const saveKey = `poc-tour-state:${account}`;
  const saved = useMemo(() => {
    try {
      const raw = sessionStorage.getItem(saveKey);
      if (!raw) return null;
      const s = JSON.parse(raw) as { tour: 'core' | 'merge'; index: number; ctx: Ctx & { baseItems: string[]; basePanels: string[] } };
      return {
        tour: s.tour,
        index: s.index,
        ctx: { ...fresh(), ...s.ctx, baseItems: new Set(s.ctx.baseItems), basePanels: new Set(s.ctx.basePanels), since: Date.now() } as Ctx,
      };
    } catch {
      return null;
    }
  }, [saveKey]);
  const [tour, setTour] = useState<'core' | 'merge' | null>(() =>
    saved ? saved.tour : localStorage.getItem(`poc-tour-core:${account}`) ? null : 'core',
  );
  const [index, setIndex] = useState(saved?.index ?? 0);
  const [menu, setMenu] = useState(false);
  const [, setTick] = useState(0);
  const [celebrate, setCelebrate] = useState(false);
  const [dragging, setDragging] = useState(false);
  useEffect(() => {
    const start = () => setDragging(true);
    const stop = () => setDragging(false);
    document.addEventListener('dragstart', start);
    document.addEventListener('dragend', stop);
    document.addEventListener('drop', stop);
    return () => {
      document.removeEventListener('dragstart', start);
      document.removeEventListener('dragend', stop);
      document.removeEventListener('drop', stop);
    };
  }, []);
  const advancing = useRef(false);
  const ctx = useRef<Ctx>(saved?.ctx ?? fresh());
  useEffect(() => {
    if (!tour) {
      sessionStorage.removeItem(saveKey);
      return;
    }
    const c = ctx.current;
    sessionStorage.setItem(
      saveKey,
      JSON.stringify({ tour, index, ctx: { ...c, baseItems: [...c.baseItems], basePanels: [...c.basePanels] } }),
    );
  });
  const steps = tour === 'merge' ? MERGE : CORE;
  const step = tour ? steps[index] : null;

  // A tour's baseline is what was there when it started.
  useEffect(() => {
    if (!data || !tour || index !== 0) return;
    ctx.current.baseItems = new Set(data.items.map((item) => item.id));
    ctx.current.basePanels = new Set(data.panels.map((panel) => panel.id));
  }, [tour, index, data]);

  useEffect(() => {
    ctx.current.since = Date.now();
  }, [index, tour]);

  // A clock, so a step that waits on time (the reading) moves on without new data, and the bubble follows a window opening.
  useEffect(() => {
    if (!step?.done) return;
    const id = window.setInterval(() => setTick((t) => t + 1), 250);
    return () => window.clearInterval(id);
  }, [step]);

  // The tour replaces the written guide: a new account no longer gets it (POC: cleared here instead).
  const cleared = useRef(false);
  useEffect(() => {
    if (!data || tour !== 'core' || cleared.current) return;
    cleared.current = true;
    const guide = data.panels.find((panel) => panel.name === 'Getting started');
    const guideItems = new Set(guide ? data.filings.filter((f) => f.panelId === guide.id).map((f) => f.itemId) : []);
    const inboxNote = data.items.find((item) => item.title.startsWith('This is your Inbox'));
    if (inboxNote) guideItems.add(inboxNote.id);
    const stamp = () => ({ commandId: uuidv7(), issuedAt: new Date().toISOString(), workspaceId });
    for (const itemId of guideItems) {
      void send({ name: 'set_dismissed', payload: { ...stamp(), itemId, dismissed: true } } as never);
    }
    if (guide) void send({ name: 'delete_panel', payload: { ...stamp(), panelId: guide.id } } as never);
    window.setTimeout(forgetWhatJustHappened, 800);
  }, [data, tour, send, workspaceId]);

  // Merge brings its practice items.
  useEffect(() => {
    if (tour !== 'merge' || ctx.current.practice.length) return;
    const made = PRACTICE.map((note) => ({ note, itemId: uuidv7() }));
    ctx.current.practice = made.map(({ itemId }) => itemId);
    made.forEach(({ note, itemId }) => {
      void send({
        name: 'capture_item',
        payload: {
          commandId: uuidv7(),
          issuedAt: new Date().toISOString(),
          workspaceId,
          itemId,
          // A kept title makes the message the Item's description.
          message: note.description,
          title: note.title,
          titleKept: true,
        },
      } as never);
    });
  }, [tour, send, workspaceId]);

  // Notices what the person made, and moves on by itself once they have done the step.
  useEffect(() => {
    if (!data || !step?.done) return;
    const c = ctx.current;
    const panel = data.panels.find((p) => !c.basePanels.has(p.id) && p.kind === 'items');
    if (panel) {
      c.newPanelId ??= panel.id;
      if (panel.id === c.newPanelId) c.panelName = panel.name;
    }
    const other = data.panels.find((p) => p.kind === 'items' && p.id !== c.newPanelId && p.name !== 'Getting started');
    if (other) c.otherPanelName = other.name;
    // Mail is not a note the person wrote: it is told apart by where it came from.
    const isNew = (item: ItemOf) => !c.baseItems.has(item.id) && !c.practice.includes(item.id);
    for (const item of data.items) {
      if (isNew(item) && item.source !== 'internal' && !c.mailIds.includes(item.id)) {
        c.mailIds.push(item.id);
        c.mailSince ??= Date.now();
      }
    }
    if (settingsOpen()) c.settingsSeen = true;
    if (step.skip?.(c) && !advancing.current) {
      advancing.current = true;
      window.setTimeout(() => {
        advancing.current = false;
        setIndex((i) => i + 1);
      }, 0);
      return;
    }
    const made = data.items.filter((item) => isNew(item) && item.source === 'internal');
    const first = made.find((item) => item.id !== c.secondItemId);
    if (first && !c.newItemId) {
      c.newItemId = first.id;
      closeCapture();
    }
    const second = made.find((item) => item.id !== c.newItemId);
    if (second && !c.secondItemId) {
      c.secondItemId = second.id;
      c.since = Date.now();
      closeCapture();
    }
    if (!advancing.current && step.done(data, c)) {
      // A moment of "done" before the next step, so the person sees it counted.
      advancing.current = true;
      setCelebrate(true);
      window.setTimeout(() => {
        setCelebrate(false);
        advancing.current = false;
        setIndex((i) => i + 1);
      }, 900);
    }
  });

  const selector = step ? step.at(ctx.current) : null;
  const one = useRect(selector);
  const other = useRect(step?.also?.(ctx.current) ?? null);
  // The bubble keeps clear of everything the step has you touch.
  const rect = useMemo(() => {
    if (!one || !other) return one;
    const left = Math.min(one.left, other.left);
    const top = Math.min(one.top, other.top);
    return new DOMRect(left, top, Math.max(one.right, other.right) - left, Math.max(one.bottom, other.bottom) - top);
  }, [one, other]);

  const end = () => {
    if (tour === 'core') localStorage.setItem(`poc-tour-core:${account}`, 'done');
    // The core tour's notes were practice too: they go at the end or on Skip, with their Undo.
    if (tour === 'core') {
      ctx.current.practice = [ctx.current.newItemId, ctx.current.secondItemId].filter((id): id is string => Boolean(id));
    }
    {
      for (const itemId of ctx.current.practice) {
        if (data?.items.some((item) => item.id === itemId)) {
          void send({
            name: 'set_dismissed',
            payload: { commandId: uuidv7(), issuedAt: new Date().toISOString(), workspaceId, itemId, dismissed: true },
          } as never);
        }
      }
      ctx.current.practice = [];
      window.setTimeout(forgetWhatJustHappened, 300);
    }
    setTour(null);
    setIndex(0);
  };

  // Brings what a step points at into view when the step opens: a practice item lands at the foot of a long Inbox.
  const also = step?.also?.(ctx.current) ?? null;
  useEffect(() => {
    if (!selector || step?.corner) return;
    const id = window.setTimeout(() => {
      const target = find(also) ?? find(selector);
      target?.scrollIntoView({ block: 'center', behavior: 'smooth' });
    }, 150);
    return () => window.clearTimeout(id);
  }, [selector, also, step]);

  // Keeps the whole bubble on screen: below what it points at, else above, else beside it.
  const bubble = useRef<HTMLDivElement>(null);
  const [height, setHeight] = useState(200);
  useLayoutEffect(() => {
    const h = bubble.current?.offsetHeight;
    if (h && h !== height) setHeight(h);
  });
  const inInbox = Boolean(find(selector)?.closest('.well-inbox'));
  // A menu open on the page (Cockpit's Child or Merge choice, a row's ⋮) is what you read; the rings step back.
  const menuOpen = typeof document !== 'undefined' && document.querySelector('[role="menu"]') !== null;
  // A window the step itself has you open (Capture, + Panel): the bubble moves clear of it and keeps only what to do,
  // so the example you are asked to type stays readable while you type it.
  const opened =
    step && !step.corner && step.action?.(ctx.current)
      ? ([...document.querySelectorAll<HTMLElement>('[role="dialog"]')].find((el) => !el.closest('[data-poc-tour]')) ?? null)
      : null;
  const openedRect = opened?.getBoundingClientRect() ?? null;
  const centred = !rect && !openedRect;
  const width = centred ? 440 : 360;
  const place = useMemo((): { style: CSSProperties; caret: CSSProperties | null } => {
    // Top right: the open window's Save and Cancel are at its foot.
    if (step?.corner) return { style: { right: 16, top: 64 }, caret: null };
    if (openedRect) {
      const margin = 12;
      const w = Math.min(width, window.innerWidth - 2 * margin);
      const top = Math.max(margin, Math.min(openedRect.top, window.innerHeight - height - margin));
      // Beside the window, narrowed to the wider side if need be: only the instruction is left in it.
      const right = window.innerWidth - openedRect.right - 2 * margin;
      const leftRoom = openedRect.left - 2 * margin;
      const side = Math.min(w, Math.max(right, leftRoom));
      if (side >= 240)
        return right >= leftRoom
          ? { style: { left: openedRect.right + margin, top, width: side }, caret: null }
          : { style: { left: openedRect.left - margin - side, top, width: side }, caret: null };
      const left = Math.min(Math.max(openedRect.left, margin), window.innerWidth - w - margin);
      if (openedRect.top - margin - height >= margin) return { style: { left, top: openedRect.top - margin - height }, caret: null };
      if (openedRect.bottom + margin + height <= window.innerHeight) return { style: { left, top: openedRect.bottom + margin }, caret: null };
      // No room anywhere: over the window's top edge, where its title is, not its text box.
      return { style: { left, top: margin }, caret: null };
    }
    if (!rect) return { style: { left: '50%', top: '42%', transform: 'translate(-50%, -50%)' }, caret: null };
    const margin = 16;
    // Room for a ring's label, which sits to the right of what it marks.
    const gap = step?.atLabel?.(ctx.current) || step?.alsoLabel?.(ctx.current) ? 120 : 16;
    const onScreen = rect.bottom > 0 && rect.top < window.innerHeight;
    // A row in the Inbox column: beside the column, level with the row, so the list stays readable.
    // Measured from the row alone, so a drop target far across the dashboard does not push it over the Inbox; kept only if it clears that target.
    if (inInbox && one && one.right + gap + width + margin < window.innerWidth) {
      const top = Math.max(margin, Math.min(one.top + one.height / 2 - height / 2, window.innerHeight - height - UNDO_BAR));
      const left = one.right + gap;
      const hits = other && !(left + width < other.left || left > other.right || top + height < other.top || top > other.bottom);
      const caretY = Math.min(Math.max(one.top + one.height / 2 - top - 8, 16), height - 32);
      if (!hits) return { style: { left, top }, caret: { left: -8, top: caretY, borderRightColor: 'var(--color-surface)' } };
    }
    const left = Math.min(Math.max(rect.left, margin), window.innerWidth - width - margin);
    const caretX = Math.min(Math.max(rect.left + Math.min(rect.width / 2, 40) - left - 8, 16), width - 32);
    if (onScreen && rect.bottom + gap + height + UNDO_BAR < window.innerHeight)
      return { style: { left, top: rect.bottom + gap }, caret: { top: -8, left: caretX, borderBottomColor: 'var(--color-accent)' } };
    if (onScreen && rect.top - gap - height > margin && rect.top < window.innerHeight)
      return { style: { left, top: rect.top - gap - height }, caret: { bottom: -8, left: caretX, borderTopColor: 'var(--color-surface)' } };
    // Whatever it points at, the bubble itself stays inside the screen.
    const top = Math.max(margin, Math.min(Math.max(rect.top, margin), window.innerHeight - height - UNDO_BAR));
    const caretY = Math.min(Math.max(rect.top + rect.height / 2 - top - 8, 16), height - 32);
    if (rect.right + gap + width + margin < window.innerWidth)
      return { style: { left: rect.right + gap, top }, caret: { left: -8, top: caretY, borderRightColor: 'var(--color-surface)' } };
    return { style: { left: Math.max(rect.left - gap - width, margin), top }, caret: { right: -8, top: caretY, borderLeftColor: 'var(--color-surface)' } };
    // openedRect is read fresh each render; its edges are what matter.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [rect, one, other, height, width, step, inInbox, openedRect?.left, openedRect?.top, openedRect?.right, openedRect?.bottom]);

  const action = step?.action?.(ctx.current, Boolean(opened)) ?? null;
  // Every tour opens on what it is for, which is not counted as a step.
  const counted = tour === 'core' ? steps.length - 2 : steps.length - 1;
  const number = index;

  return (
    <>
      <button
        type="button"
        aria-label="Tours"
        onClick={() => setMenu((m) => !m)}
        className="fixed bottom-4 right-4 z-floating h-9 w-9 rounded-full bg-accent text-sm font-semibold text-white shadow-lg"
      >
        ?
      </button>
      {menu && (
        <div className="fixed bottom-16 right-4 z-floating min-w-56 rounded-md border border-shade/10 bg-surface p-1 text-sm text-ink shadow-lg">
          {[
            ['core', 'Getting started · 2 min'],
          ].map(([id, label]) => (
            <button
              key={id}
              type="button"
              className="block w-full rounded px-3 py-2 text-left hover:bg-shade/5"
              onClick={() => {
                ctx.current = fresh();
                setIndex(0);
                setTour(id as 'core' | 'merge');
                setMenu(false);
              }}
            >
              {label}
            </button>
          ))}
        </div>
      )}
      <style>{`
        @keyframes poc-tour-pop { from { opacity: 0; transform: translateY(6px) scale(.96); } to { opacity: 1; transform: none; } }
        @keyframes poc-tour-pop-centre { from { opacity: 0; transform: translate(-50%, -46%) scale(.94); } to { opacity: 1; transform: translate(-50%, -50%); } }
        @keyframes poc-tour-glow {
          0%, 100% { box-shadow: 0 0 0 3px var(--color-accent), 0 0 0 6px color-mix(in srgb, var(--color-accent) 35%, transparent), 0 0 24px 6px color-mix(in srgb, var(--color-accent-soft) 45%, transparent); }
          50% { box-shadow: 0 0 0 3px var(--color-accent-soft), 0 0 0 12px color-mix(in srgb, var(--color-accent) 0%, transparent), 0 0 36px 12px color-mix(in srgb, var(--color-accent-soft) 60%, transparent); }
        }
        @keyframes poc-tour-breathe { 0%, 100% { border-color: var(--color-accent-soft); } 50% { border-color: color-mix(in srgb, var(--color-accent-soft) 35%, transparent); } }
        @keyframes poc-tour-tick { 0% { transform: scale(.4); opacity: 0; } 60% { transform: scale(1.15); opacity: 1; } 100% { transform: scale(1); } }
        @keyframes poc-tour-shimmer { from { background-position: -200% 0; } to { background-position: 200% 0; } }
      `}</style>
      {/* While you drag, the tour steps back: Cockpit's own fade, ring and "Child or merge" label are what you read. */}
      {step && other && !step.corner && !dragging && !menuOpen && !opened && <Ring rect={other} label={step.alsoLabel?.(ctx.current)} />}
      {step && one && !step.corner && !dragging && !menuOpen && !opened && <Ring rect={one} label={step.atLabel?.(ctx.current)} />}
      {step && (
        <div
          key={`${tour}-${index}`}
          ref={bubble}
          data-poc-tour
          // Not a dialog: Cockpit turns its single-key shortcuts off while one is open, and the tour asks for C.
          role="region"
          aria-live="polite"
          aria-label={step.title}
          className="fixed max-w-[calc(100vw-2rem)] rounded-xl bg-surface text-sm text-ink"
          style={{
            width,
            ...place.style,
            // Above an open window for a corner step: what it explains is in that window.
            zIndex: step.corner || opened ? 60 : 30,
            // Faded and let through while you drag, so it hides nothing you might drop on.
            opacity: dragging ? 0.25 : 1,
            pointerEvents: dragging ? 'none' : undefined,
            transition: 'opacity .15s',
            border: '1px solid color-mix(in srgb, var(--color-accent) 55%, transparent)',
            boxShadow:
              '0 18px 50px -12px rgb(0 0 0 / .55), 0 0 0 4px color-mix(in srgb, var(--color-accent) 18%, transparent), 0 0 40px -8px color-mix(in srgb, var(--color-accent) 70%, transparent)',
            // `backwards`, not `both`: a held end state would override the fade while you drag.
            animation: `${centred ? 'poc-tour-pop-centre' : 'poc-tour-pop'} .28s cubic-bezier(.2,.9,.3,1.2) backwards`,
          }}
        >
          {place.caret && (
            <span
              aria-hidden
              className="absolute h-0 w-0"
              style={{ border: '8px solid transparent', ...place.caret }}
            />
          )}
          <div
            className={`flex items-center gap-3 rounded-t-xl text-white ${centred ? 'px-5 py-4' : 'px-4 py-3'}`}
            style={{ background: 'linear-gradient(135deg, var(--color-accent) 0%, var(--color-accent-deep) 60%, #3f3772 100%)' }}
          >
            <span
              aria-hidden
              className={`flex shrink-0 items-center justify-center rounded-full bg-white/15 ${centred ? 'h-12 w-12 text-2xl' : 'h-9 w-9 text-lg'}`}
              style={celebrate ? { animation: 'poc-tour-tick .45s ease-out both' } : undefined}
            >
              {celebrate ? '✓' : step.icon}
            </span>
            <div className="min-w-0 flex-1">
              <strong className={`block leading-tight ${centred ? 'text-lg' : 'text-base'}`}>
                {celebrate ? 'Nice, that’s it' : step.title}
              </strong>
              {number >= 1 && number <= counted && (
                <span className="mt-1.5 flex gap-1" aria-label={`Step ${number} of ${counted}`}>
                  {Array.from({ length: counted }, (_, i) => (
                    <span
                      key={i}
                      className="h-1.5 rounded-full transition-all"
                      style={{
                        width: i + 1 === number ? 18 : 6,
                        background: i + 1 <= number ? 'white' : 'rgb(255 255 255 / .3)',
                      }}
                    />
                  ))}
                </span>
              )}
            </div>
          </div>
          <div className={centred ? 'px-5 pt-4 pb-4 text-[15px]' : 'px-4 pt-3 pb-3'}>
            {/* The words scroll inside a bubble taller than the screen; its buttons below stay in view. */}
            <div className="overflow-y-auto" style={{ maxHeight: 'calc(100vh - 190px)' }}>
            {!opened && <p className="mb-3 whitespace-pre-line leading-relaxed">{step.body(ctx.current, data)}</p>}
            {action && !celebrate && (
              <p
                className="mb-3 flex gap-2.5 rounded-lg px-3 py-2 font-semibold"
                style={{
                  background: 'color-mix(in srgb, var(--color-accent) 16%, transparent)',
                  borderLeft: '3px solid var(--color-accent)',
                }}
              >
                <span className="relative mt-1 flex h-2.5 w-2.5 shrink-0" aria-hidden>
                  <span className="absolute inline-flex h-full w-full animate-ping rounded-full bg-accent opacity-75" />
                  <span className="relative inline-flex h-2.5 w-2.5 rounded-full bg-accent" />
                </span>
                <span>
                  <span className="text-accent-deep">Your turn: </span>
                  {action}
                </span>
              </p>
            )}
            {step.done && !action && !celebrate && (
              <div
                aria-hidden
                className="mb-3 h-1.5 rounded-full"
                style={{
                  background:
                    'linear-gradient(90deg, transparent, var(--color-accent-soft), transparent) 0 0 / 200% 100%, color-mix(in srgb, var(--color-accent) 15%, transparent)',
                  animation: 'poc-tour-shimmer 1.4s linear infinite',
                }}
              />
            )}
            </div>
            <div className="flex items-center justify-between">
              <button type="button" className="text-xs text-ink-soft hover:underline" onClick={end}>
                {index === steps.length - 1 ? '' : 'Skip tour'}
              </button>
              {step.cta && !celebrate && (
                <span className="flex items-center gap-3">
                  <button
                    type="button"
                    className="text-sm text-ink-soft hover:underline"
                    onClick={() => {
                      ctx.current.skipMail = true;
                      setTick((t) => t + 1);
                    }}
                  >
                    Not now
                  </button>
                  <button
                    type="button"
                    className={`rounded-lg bg-accent font-semibold text-white shadow-md hover:bg-accent-hover ${centred ? 'px-5 py-2 text-[15px]' : 'px-4 py-1.5'}`}
                    onClick={openConnections}
                  >
                    {step.cta}
                  </button>
                </span>
              )}
              {!step.done && (
                <button
                  type="button"
                  className={`rounded-lg bg-accent font-semibold text-white shadow-md hover:bg-accent-hover ${centred ? 'px-5 py-2 text-[15px]' : 'px-4 py-1.5'}`}
                  onClick={() => (index === steps.length - 1 ? end() : setIndex(index + 1))}
                >
                  {index === steps.length - 1 ? (tour === 'core' ? 'Let’s go' : 'Done') : index === 0 ? 'Show me →' : 'Next →'}
                </button>
              )}
            </div>
          </div>
        </div>
      )}
    </>
  );
}

/**
 * The tour's mark on something a step has you touch: dashed and inside its edges, so two neighbouring rows stay two
 * marks and it never reads as Cockpit's own solid drop ring. Its label sits to its right, off the rows around it.
 */
export function Ring({ rect, label }: { rect: DOMRect; label?: string | undefined }) {
  return (
    <div
      aria-hidden
      className="pointer-events-none fixed rounded-md"
      style={{
        zIndex: 30, // z-floating: menus share it and open later on the page, so they draw over the tour
        left: rect.left + 2,
        top: rect.top + 2,
        width: rect.width - 4,
        height: rect.height - 4,
        border: '2px dashed var(--color-accent-soft)',
        background: 'color-mix(in srgb, var(--color-accent) 10%, transparent)',
        animation: 'poc-tour-breathe 1.6s ease-in-out infinite',
      }}
    >
      {/* Beside what it marks; inside it where there is no room on the right (a Panel at the dashboard's edge). */}
      {label && (
        <span
          className="absolute top-1/2 whitespace-nowrap rounded-full px-2.5 py-1 text-xs font-semibold text-white shadow"
          style={
            rect.right + 150 < window.innerWidth
              ? { left: 'calc(100% + 10px)', transform: 'translateY(-50%)', background: 'var(--color-accent)' }
              : { left: '50%', transform: 'translate(-50%, -50%)', background: 'var(--color-accent)' }
          }
        >
          {rect.right + 150 < window.innerWidth ? `← ${label}` : label}
        </span>
      )}
    </div>
  );
}
