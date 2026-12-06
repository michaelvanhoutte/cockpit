import { useCallback, useEffect, useLayoutEffect, useState } from 'react';
import { createPortal } from 'react-dom';

/**
 * POC (throwaway): *Show me* in each `+` window lights up the real screen
 * behind it, one level at a time (Workspaces, then Dashboards, then Panels),
 * so what is explained is the app as the person sees it: their colours, their
 * names, the current layout. Nothing is drawn but a spotlight and a bubble, so
 * it never goes stale when the screen changes.
 */

export type Level = 'workspace' | 'dashboard' | 'panel';

const ORDER: Level[] = ['workspace', 'dashboard', 'panel'];

/** When to make another, the one line the `+` window keeps. */
export const WHEN_TO_MAKE_ONE: Record<Level, string> = {
  workspace: 'Most people need only one.',
  dashboard: 'One per project or customer is a good start.',
  panel: 'Name it after what you would look for: a customer, Waiting on others, Next board meeting.',
};

const SAYS: Record<Level, { title: string; text: (shared: boolean) => string }> = {
  workspace: {
    title: 'Workspaces',
    text: () =>
      'Each Workspace is a separate world: its own mail, Dashboards and Items. Switching here switches everything. Make another only for a different life, like a second employer.',
  },
  dashboard: {
    title: 'Dashboards',
    text: () =>
      'Pages inside this Workspace. They all draw on the same mail and Items, each arranged its own way. Make one per project or customer.',
  },
  panel: {
    title: 'Panels',
    text: (shared) =>
      shared
        ? 'Boxes on this page that hold Items. One Item can be in several Panels at once, like the one lit in two places here.'
        : 'Boxes on this page that hold Items. One Item can be in several Panels at once and is still one Item.',
  },
};

interface Box {
  top: number;
  left: number;
  width: number;
  height: number;
}

const PAD = 6;

function boxOf(rects: DOMRect[]): Box | null {
  const seen = rects.filter((rect) => rect.width > 0 && rect.height > 0);
  if (seen.length === 0) return null;
  const top = Math.max(0, Math.min(...seen.map((r) => r.top)) - PAD);
  const left = Math.max(0, Math.min(...seen.map((r) => r.left)) - PAD);
  const bottom = Math.min(window.innerHeight, Math.max(...seen.map((r) => r.bottom)) + PAD);
  const right = Math.min(window.innerWidth, Math.max(...seen.map((r) => r.right)) + PAD);
  return { top, left, width: right - left, height: bottom - top };
}

/** Where each level is on screen now, and an Item drawn in two Panels, where there is one. */
function measure(level: Level): { box: Box | null; each?: Box[]; shared: Box[] } {
  if (level === 'workspace') {
    const nav = document.querySelector('nav[aria-label="Workspaces"]');
    return { box: nav ? boxOf([nav.getBoundingClientRect()]) : null, shared: [] };
  }
  if (level === 'dashboard') {
    // The tabs and their +, not the + Panel and menu that share the bar.
    const tabs = [...document.querySelectorAll('nav[aria-label="Dashboards"] a, button[aria-label="Add a dashboard"]')];
    return { box: boxOf(tabs.map((tab) => tab.getBoundingClientRect())), shared: [] };
  }
  const cells = [...document.querySelectorAll<HTMLElement>('[data-panel-cell]')];
  const box = boxOf(cells.map((cell) => cell.getBoundingClientRect()));
  const each = cells.flatMap((cell) => boxOf([cell.getBoundingClientRect()]) ?? []);
  const where = new Map<string, HTMLElement[]>();
  for (const cell of cells) {
    for (const row of cell.querySelectorAll<HTMLElement>('[data-item-id]')) {
      const id = row.dataset.itemId!;
      const rows = where.get(id) ?? [];
      if (!rows.some((one) => one.closest('[data-panel-cell]') === cell)) rows.push(row);
      where.set(id, rows);
    }
  }
  const twice = [...where.values()].find((rows) => rows.length >= 2) ?? [];
  return { box, each, shared: twice.flatMap((row) => boxOf([row.getBoundingClientRect()]) ?? []) };
}

function Spotlight({ making, onDone }: { making: Level; onDone: () => void }) {
  const [step, setStep] = useState(0);
  const level = ORDER[step]!;
  const [seen, setSeen] = useState(() => measure(level));
  const remeasure = useCallback(() => setSeen(measure(level)), [level]);
  useLayoutEffect(remeasure, [remeasure]);
  useEffect(() => {
    window.addEventListener('resize', remeasure);
    const key = (event: KeyboardEvent) => {
      if (event.key === 'Escape') onDone();
      if (event.key === 'ArrowRight') setStep((now) => Math.min(now + 1, ORDER.length - 1));
      if (event.key === 'ArrowLeft') setStep((now) => Math.max(now - 1, 0));
    };
    window.addEventListener('keydown', key);
    return () => {
      window.removeEventListener('resize', remeasure);
      window.removeEventListener('keydown', key);
    };
  }, [remeasure, onDone]);

  const box = seen.box ?? { top: window.innerHeight / 2, left: window.innerWidth / 2, width: 0, height: 0 };
  // Below what is lit, else above it, else in the bottom-left corner, over the dimmed Inbox.
  const below = box.top + box.height + 16;
  const roomBelow = window.innerHeight - below > 220;
  const roomAbove = box.top > 236;
  const bubbleTop = roomBelow ? below : roomAbove ? box.top - 236 : window.innerHeight - 216;
  const bubbleLeft = roomBelow || roomAbove ? Math.min(Math.max(16, box.left), window.innerWidth - 16 - 352) : 16;
  // In the corner it narrows to the room left of what is lit, where there is enough.
  const bubbleWidth = roomBelow || roomAbove || box.left - 28 < 240 ? 352 : Math.min(352, box.left - 28);
  const last = step === ORDER.length - 1;
  const says = SAYS[level];

  return createPortal(
    <div className="fixed inset-0 z-[70]" role="dialog" aria-modal="true" aria-label={says.title}>
      {/* The spotlight: the screen dimmed everywhere but here, moving from level to level. */}
      <div
        className="pointer-events-none absolute rounded-lg ring-2 ring-accent transition-all duration-500 ease-out"
        style={{ ...box, boxShadow: '0 0 0 9999px rgb(0 0 0 / 0.6)' }}
      />
      {/* Each Panel ringed on its own, so they read as separate boxes. */}
      {(seen.each ?? []).map((one, index) => (
        <div key={`p${index}`} className="pointer-events-none absolute rounded-md ring-1 ring-accent/70" style={one} />
      ))}
      {seen.shared.map((one, index) => (
        <div
          key={index}
          className="pointer-events-none absolute animate-pulse rounded-md ring-2 ring-accent"
          style={one}
        />
      ))}
      <div
        className="absolute rounded-lg border border-shade/10 bg-surface p-4 text-sm text-ink shadow-lg transition-all duration-500 ease-out"
        style={{ top: bubbleTop, left: bubbleLeft, width: bubbleWidth }}
      >
        <div className="flex items-baseline gap-2">
          <div className="text-[15px] font-semibold">{says.title}</div>
          {level === making && (
            <span className="rounded-full bg-accent-tint px-2 py-0.5 text-[11px] text-accent-deep">
              you are adding one
            </span>
          )}
        </div>
        <p className="pt-1.5 text-ink-soft">{says.text(seen.shared.length > 0)}</p>
        <div className="flex items-center gap-2 pt-3">
          <span className="flex gap-1" aria-label={`Step ${step + 1} of ${ORDER.length}`}>
            {ORDER.map((one, index) => (
              <span key={one} className={`size-1.5 rounded-full ${index === step ? 'bg-accent' : 'bg-shade/30'}`} />
            ))}
          </span>
          <span className="flex-1" />
          {step > 0 && (
            <button
              type="button"
              onClick={() => setStep(step - 1)}
              className="rounded-md border border-shade/10 px-3 py-1.5 text-sm text-ink-soft hover:bg-accent-tint"
            >
              Back
            </button>
          )}
          <button
            type="button"
            autoFocus
            onClick={() => (last ? onDone() : setStep(step + 1))}
            className="rounded-md bg-accent px-3 py-1.5 text-sm font-medium text-on-accent hover:bg-accent-hover"
          >
            {last ? 'Back to naming' : 'Next'}
          </button>
        </div>
      </div>
    </div>,
    document.body,
  );
}

/** The *Show me* link and the spotlight it opens; the window hides while it runs. */
export function useShowMe(making: Level | undefined) {
  const [showing, setShowing] = useState(false);
  // A button of its own, not a link at the end of a sentence: it is the way to understand what is being made.
  const link = making ? (
    <button
      type="button"
      onClick={() => setShowing(true)}
      className="mt-3 flex w-full items-center gap-3 rounded-md border border-accent/40 bg-accent-tint px-3 py-2.5 text-left hover:border-accent hover:bg-accent/15 focus-visible:outline-2 focus-visible:outline-accent"
    >
      <span
        aria-hidden="true"
        className="flex size-8 shrink-0 items-center justify-center rounded-full bg-accent text-on-accent"
      >
        <svg viewBox="0 0 16 16" className="ml-0.5 size-3.5" fill="currentColor">
          <path d="M4 2.5v11l9-5.5z" />
        </svg>
      </span>
      <span className="min-w-0">
        <span className="block text-sm font-semibold text-accent-deep">
          Show me what a {SAYS[making].title.slice(0, -1)} is
        </span>
        <span className="block text-xs text-ink-soft">A 20-second look at your own screen</span>
      </span>
    </button>
  ) : null;
  const spotlight = making && showing ? <Spotlight making={making} onDone={() => setShowing(false)} /> : null;
  return { showing, link, spotlight };
}
