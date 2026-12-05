// POC: a learn-by-doing tour. Throwaway - no tests, no docs.
import { useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { filingsThatFile, itemsInTheInbox, uuidv7 } from '@cockpit/shared';
import { useSnapshot } from '../api/useSnapshot';
import { useSendCommand } from '../api/queries';
import { forgetWhatJustHappened } from '../undo';

type Snap = NonNullable<ReturnType<typeof useSnapshot>['data']>;
type ItemOf = Snap['items'][number];

interface Step {
  /** CSS selector of what the bubble points at, `text:<label>` for a button by its words; null centres it. */
  at: (ctx: Ctx) => string | null;
  title: string;
  body: (ctx: Ctx, snap: Snap | undefined) => string;
  /** What the person does now, shown on its own line. */
  action?: (ctx: Ctx) => string | null;
  /** True once the person has done it; absent means a Next button. */
  done?: (snap: Snap, ctx: Ctx) => boolean;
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
}

const READ_WAIT_MS = 20_000;

const PRACTICE = [
  'Find a venue for the team day',
  'Book the venue for the team day - somewhere near the station',
];

function inbox(snap: Snap) {
  return itemsInTheInbox(snap.items, filingsThatFile(snap.filings, snap.panels), snap.children);
}

function closeCapture() {
  window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
}

function rowOf(id: string | null) {
  return id ? `li[data-item-row][data-item-id="${id}"]` : null;
}

const PRIORITY: Record<string, string> = { high: 'High', low: 'Low', medium: 'Medium' };

/** What Cockpit's reading made of a note, in words. */
function whatItRead(item: ItemOf | undefined): string {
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
    title: 'Welcome to Cockpit',
    body: () =>
      'Cockpit holds what you can’t deal with right now and don’t want to forget, and it does the tidying for you.\n\nIn two minutes you’ll type a note the way you’d text yourself, and watch Cockpit make sense of it.',
  },
  {
    at: () => 'text:+ Panel',
    title: 'Make a place for things',
    body: () => 'A Panel is a box on your dashboard for one kind of thing: home, a project, what you’re waiting on.',
    action: () => 'Press + Panel and call it Home.',
    done: (snap, ctx) => snap.panels.some((panel) => !ctx.basePanels.has(panel.id) && panel.kind === 'items'),
  },
  {
    at: () => '[data-shortcut-tip="capture"]',
    title: 'Capture a note',
    body: () => 'Write it the way you’d text yourself: short, abbreviated, with a day in it. Don’t tidy it up.',
    action: () => 'Press C, type something like “dinner w steven fri, confirm, urgent” and press Ctrl+Enter.',
    done: (snap, ctx) => inbox(snap).some((item) => !ctx.baseItems.has(item.id)),
  },
  {
    at: (ctx) => rowOf(ctx.newItemId) ?? '.well-inbox',
    title: 'Cockpit is reading it',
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
    title: 'It makes sense of it',
    body: (ctx, snap) =>
      ctx.readTimedOut
        ? 'The reading is taking longer than usual. The row updates by itself when it lands: a clear title, the next step, the day and the priority you mentioned.'
        : `${whatItRead(snap?.items.find((it) => it.id === ctx.newItemId))}\n\nIt only uses what you wrote: it never makes up a date or a step.`,
  },
  {
    at: (ctx) => (ctx.secondItemId ? rowOf(ctx.secondItemId) : '[data-shortcut-tip="capture"]'),
    title: 'Tell it where it goes',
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
    done: (snap, ctx) =>
      snap.filings.some(
        (filing) => filing.panelId === ctx.newPanelId && !ctx.baseItems.has(filing.itemId) && filing.itemId !== ctx.newItemId,
      ),
  },
  {
    at: (ctx) => (ctx.secondItemId ? `[data-panel-cell="${ctx.newPanelId}"] ${rowOf(ctx.secondItemId)}` : null),
    title: 'Finish it',
    body: (ctx) => `It’s on ${ctx.panelName} now. When it’s handled, you finish it.`,
    action: () =>
      'Point at its row and press ✓. Waiting on someone? ⋮ › Wait for reply. Never needed doing? ⋮ › Dismiss.',
    done: (snap, ctx) => {
      const item = snap.items.find((it) => it.id === ctx.secondItemId);
      return !item || Boolean(item.completedAt) || Boolean(item.waitingSince) || Boolean(item.deletedAt);
    },
  },
  {
    at: () => null,
    title: 'That’s Cockpit',
    body: () =>
      'You capture in your own words, Cockpit reads and files it, you finish it.\n\nConnect Gmail or Outlook from the circle at the top right, and the mail you flag lands here, read the same way. Short tours for whiteboards, boards, merging and splitting are under ?.',
  },
];

const MERGE: Step[] = [
  {
    at: (ctx) => rowOf(ctx.practice[1] ?? null) ?? '.well-inbox',
    title: 'Two items that say the same',
    body: () => 'I’ve put two practice items in your Inbox.',
    action: () => 'Drag “Book the venue…” onto “Find a venue…”, let go, and choose Merge into.',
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
    title: 'Merged',
    body: () => 'One item now, holding the words of both. That’s the practice done: I’ll take it away when you close this.',
  },
];

function find(selector: string | null): Element | null {
  if (!selector) return null;
  if (selector.startsWith('text:')) {
    const label = selector.slice(5);
    return [...document.querySelectorAll('button')].find((b) => b.textContent?.trim() === label) ?? null;
  }
  return document.querySelector(selector);
}

function useRect(selector: string | null) {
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
});

export function Tour({ workspaceId }: { workspaceId: string }) {
  const { data } = useSnapshot(workspaceId);
  const send = useSendCommand();
  const [tour, setTour] = useState<'core' | 'merge' | null>(() =>
    localStorage.getItem('poc-tour-core') ? null : 'core',
  );
  const [index, setIndex] = useState(0);
  const [menu, setMenu] = useState(false);
  const [, setTick] = useState(0);
  const ctx = useRef<Ctx>(fresh());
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

  // A clock, so a step that waits on time (the reading) moves on without new data.
  useEffect(() => {
    if (!step?.done) return;
    const id = window.setInterval(() => setTick((t) => t + 1), 1000);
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
    const ids = PRACTICE.map(() => uuidv7());
    ctx.current.practice = ids;
    ids.forEach((itemId, i) => {
      void send({
        name: 'capture_item',
        payload: {
          commandId: uuidv7(),
          issuedAt: new Date().toISOString(),
          workspaceId,
          itemId,
          message: PRACTICE[i],
          title: PRACTICE[i],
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
    const made = data.items.filter((item) => !c.baseItems.has(item.id) && !c.practice.includes(item.id));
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
    if (step.done(data, c)) setIndex((i) => i + 1);
  });

  const selector = step ? step.at(ctx.current) : null;
  const rect = useRect(selector);

  const end = () => {
    if (tour === 'core') localStorage.setItem('poc-tour-core', 'done');
    if (tour === 'merge') {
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

  // Keeps the whole bubble on screen: below what it points at, else above, else beside it.
  const bubble = useRef<HTMLDivElement>(null);
  const [height, setHeight] = useState(200);
  useLayoutEffect(() => {
    const h = bubble.current?.offsetHeight;
    if (h && h !== height) setHeight(h);
  });
  const place = useMemo(() => {
    if (!rect) return { left: '50%', top: '40%', transform: 'translate(-50%, -50%)' } as const;
    const margin = 16;
    const width = 352;
    const left = Math.min(Math.max(rect.left, margin), window.innerWidth - width - margin);
    if (rect.bottom + 12 + height + margin < window.innerHeight) return { left, top: rect.bottom + 12 } as const;
    if (rect.top - 12 - height > margin) return { left, top: rect.top - 12 - height } as const;
    const top = Math.min(Math.max(rect.top, margin), window.innerHeight - height - margin);
    const beside = rect.right + 12 + width + margin < window.innerWidth ? rect.right + 12 : Math.max(rect.left - 12 - width, margin);
    return { left: beside, top } as const;
  }, [rect, height]);

  const action = step?.action?.(ctx.current) ?? null;
  const counted = tour === 'core' ? steps.length - 2 : steps.length;
  const number = tour === 'core' ? index : index + 1;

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
            ['merge', 'Merge two items · 1 min'],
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
      {step && rect && (
        <div
          aria-hidden
          className="pointer-events-none fixed rounded-lg ring-4 ring-accent/60"
          style={{ zIndex: 1000, left: rect.left - 4, top: rect.top - 4, width: rect.width + 8, height: rect.height + 8 }}
        />
      )}
      {step && (
        <div
          ref={bubble}
          role="dialog"
          aria-label={step.title}
          className="fixed w-88 max-w-[calc(100vw-2rem)] rounded-lg border border-shade/10 bg-surface p-3 text-sm text-ink shadow-lg"
          style={{ ...place, width: 352, zIndex: 1001 }}
        >
          <div className="mb-1 flex items-baseline justify-between gap-2">
            <strong>{step.title}</strong>
            {number >= 1 && number <= counted && (
              <span className="shrink-0 text-xs text-ink-soft">
                Step {number} of {counted}
              </span>
            )}
          </div>
          <p className="mb-2 whitespace-pre-line">{step.body(ctx.current, data)}</p>
          {action && (
            <p className="mb-3 flex gap-2 rounded-md bg-accent/10 px-2 py-1.5 font-semibold">
              <span className="mt-1.5 inline-block h-2 w-2 shrink-0 animate-pulse rounded-full bg-accent" aria-hidden />
              <span>Your turn: {action}</span>
            </p>
          )}
          <div className="flex items-center justify-between">
            <button type="button" className="text-ink-soft hover:underline" onClick={end}>
              {index === steps.length - 1 ? '' : 'Skip tour'}
            </button>
            {step.done ? (
              !action && (
                <span className="flex items-center gap-1.5 text-xs text-ink-soft">
                  <span className="inline-block h-2 w-2 animate-pulse rounded-full bg-accent" aria-hidden />
                  Reading…
                </span>
              )
            ) : (
              <button
                type="button"
                className="rounded-md bg-accent px-3 py-1.5 font-medium text-white"
                onClick={() => (index === steps.length - 1 ? end() : setIndex(index + 1))}
              >
                {index === steps.length - 1 ? 'Done' : index === 0 ? 'Show me' : 'Next'}
              </button>
            )}
          </div>
        </div>
      )}
    </>
  );
}
