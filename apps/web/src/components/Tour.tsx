// POC: a learn-by-doing tour. Throwaway - no tests, no docs.
import { useEffect, useMemo, useRef, useState } from 'react';
import { filingsThatFile, itemsInTheInbox, uuidv7 } from '@cockpit/shared';
import { useSnapshot } from '../api/useSnapshot';
import { useSendCommand } from '../api/queries';
import { forgetWhatJustHappened } from '../undo';

type Snap = NonNullable<ReturnType<typeof useSnapshot>['data']>;

interface Step {
  /** CSS selector of what the bubble points at; null centres it. */
  at: (ctx: Ctx) => string | null;
  title: string;
  body: (ctx: Ctx) => string;
  /** True once the person has done it; absent means a Next button. */
  done?: (snap: Snap, ctx: Ctx) => boolean;
  /** Runs when the step opens. */
  enter?: (ctx: Ctx) => void;
}

interface Ctx {
  baseItems: Set<string>;
  basePanels: Set<string>;
  newItemId: string | null;
  newPanelId: string | null;
  practice: string[];
  seen?: boolean;
}

const PRACTICE = [
  'Find a venue for the team day',
  'Book the venue for the team day - somewhere near the station',
];

function inbox(snap: Snap) {
  return itemsInTheInbox(snap.items, filingsThatFile(snap.filings, snap.panels), snap.children);
}

const CORE: Step[] = [
  {
    at: () => null,
    title: 'Welcome to Cockpit',
    body: () =>
      'Cockpit holds the things you can’t handle right now and don’t want to forget. Two minutes, and you’ll have done the three things you do every day: capture, file and finish.',
  },
  {
    at: () => '[data-shortcut-tip="capture"]',
    title: '1 · Capture a thought',
    body: () => 'Press Capture (or the C key), type something you need to remember, and press the Capture button.',
    done: (snap, ctx) => inbox(snap).some((item) => !ctx.baseItems.has(item.id)),
  },
  {
    at: (ctx) => (ctx.newItemId ? `li[data-item-row][data-item-id="${ctx.newItemId}"]` : '.well-inbox'),
    title: 'It landed in your Inbox',
    body: () =>
      'There it is. Everything arrives in your Inbox first: what you capture, and the mail you flag once you connect it. Close the Capture window (Esc), then give your item a home: make a Panel for it with + Panel, top right.',
    done: (snap, ctx) => snap.panels.some((panel) => !ctx.basePanels.has(panel.id) && panel.kind === 'items'),
  },
  {
    at: (ctx) => (ctx.newPanelId ? `[data-panel-cell="${ctx.newPanelId}"]` : null),
    title: '2 · File it',
    body: () => 'Drag your item from the Inbox and drop it on your new Panel.',
    done: (snap, ctx) => snap.filings.some((filing) => filing.itemId === ctx.newItemId && filing.panelId === ctx.newPanelId),
  },
  {
    at: (ctx) => (ctx.newItemId ? `li[data-item-row][data-item-id="${ctx.newItemId}"]` : null),
    title: '3 · Finish it',
    body: () =>
      'When it’s handled, point at its row and press ✓. Waiting on someone instead? Its ⋮ menu has Wait for reply, and Dismiss for what never needed doing.',
    done: (snap, ctx) => {
      const item = snap.items.find((it) => it.id === ctx.newItemId);
      return !item || Boolean(item.completedAt) || Boolean(item.waitingSince);
    },
  },
  {
    at: () => null,
    title: 'That’s the core',
    body: () =>
      'Capture, file, finish. Short tours for whiteboards, boards, merging and splitting are under ? whenever you want them.',
  },
];

const MERGE: Step[] = [
  {
    at: (ctx) => (ctx.practice[1] ? `li[data-item-row][data-item-id="${ctx.practice[1]}"]` : '.well-inbox'),
    title: 'Merge · two items that say the same',
    body: () =>
      'I’ve put two practice items in your Inbox. Drag “Book the venue…” onto “Find a venue…”, let go, and choose Merge into.',
    done: (snap, ctx) => {
      if (snap.items.some((item) => item.id === ctx.practice[1])) {
        ctx.seen = true;
        return false;
      }
      return Boolean(ctx.seen);
    },
  },
  {
    at: (ctx) => (ctx.practice[0] ? `li[data-item-row][data-item-id="${ctx.practice[0]}"]` : null),
    title: 'Merged',
    body: () =>
      'One item now, holding the words of both. That’s the practice done: I’ll take it away when you close this.',
  },
];

function useRect(selector: string | null) {
  const [rect, setRect] = useState<DOMRect | null>(null);
  useEffect(() => {
    if (!selector) {
      setRect(null);
      return;
    }
    const tick = () => setRect(document.querySelector(selector)?.getBoundingClientRect() ?? null);
    tick();
    const id = window.setInterval(tick, 200);
    return () => window.clearInterval(id);
  }, [selector]);
  return rect;
}

export function Tour({ workspaceId }: { workspaceId: string }) {
  const { data } = useSnapshot(workspaceId);
  const send = useSendCommand();
  const [tour, setTour] = useState<'core' | 'merge' | null>(() =>
    localStorage.getItem('poc-tour-core') ? null : 'core',
  );
  const [index, setIndex] = useState(0);
  const [menu, setMenu] = useState(false);
  const ctx = useRef<Ctx>({ baseItems: new Set(), basePanels: new Set(), newItemId: null, newPanelId: null, practice: [] });
  const steps = tour === 'merge' ? MERGE : CORE;
  const step = tour ? steps[index] : null;

  // A tour's baseline is what was there when it started.
  useEffect(() => {
    if (!data || !tour || index !== 0) return;
    ctx.current.baseItems = new Set(data.items.map((item) => item.id));
    ctx.current.basePanels = new Set(data.panels.map((panel) => panel.id));
  }, [tour, index, data]);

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

  // Moves on by itself once the person has done the step.
  useEffect(() => {
    if (!data || !step?.done) return;
    const fresh = inbox(data).find((item) => !ctx.current.baseItems.has(item.id));
    if (fresh && !ctx.current.newItemId) ctx.current.newItemId = fresh.id;
    const panel = data.panels.find((p) => !ctx.current.basePanels.has(p.id) && p.kind === 'items');
    if (panel && !ctx.current.newPanelId) ctx.current.newPanelId = panel.id;
    if (step.done(data, ctx.current)) setIndex((i) => i + 1);
  }, [data, step]);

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

  const place = useMemo(() => {
    if (!rect) return { left: '50%', top: '40%', transform: 'translate(-50%, -50%)' } as const;
    const below = rect.bottom + 12;
    const left = Math.min(Math.max(rect.left, 16), window.innerWidth - 336);
    if (below + 180 < window.innerHeight) return { left, top: below } as const;
    return { left: Math.min(rect.right + 12, window.innerWidth - 336), top: Math.max(rect.top, 16) } as const;
  }, [rect]);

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
                ctx.current = { baseItems: new Set(), basePanels: new Set(), newItemId: null, newPanelId: null, practice: [] };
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
          role="dialog"
          aria-label={step.title}
          className="fixed w-80 max-w-[calc(100vw-2rem)] rounded-lg border border-shade/10 bg-surface p-3 text-sm text-ink shadow-lg"
          style={{ ...place, zIndex: 1001 }}
        >
          <div className="mb-1 flex items-baseline justify-between gap-2">
            <strong>{step.title}</strong>
            <span className="text-xs text-ink-soft">
              {index + 1} / {steps.length}
            </span>
          </div>
          <p className="mb-3">{step.body(ctx.current)}</p>
          <div className="flex items-center justify-between">
            <button type="button" className="text-ink-soft hover:underline" onClick={end}>
              {index === steps.length - 1 ? '' : 'Skip tour'}
            </button>
            {step.done ? (
              <span className="text-xs italic text-ink-soft">Waiting for you…</span>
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
