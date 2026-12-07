import { useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react';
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

// One short line each: what moves on screen does the explaining, the words only name it.
const SAYS: Record<Level, { title: string; text: (shared: boolean) => string }> = {
  workspace: {
    title: 'Workspaces',
    text: () => 'A separate world, with its own mail and Dashboards. A second job would get its own.',
  },
  dashboard: {
    title: 'Dashboards',
    text: (many) =>
      many
        ? 'Pages over the same mail and Items, each arranged its own way. Watch: the Inbox stays, the Panels change.'
        : 'Pages over the same mail and Items, each arranged its own way, like one per customer.',
  },
  panel: {
    title: 'Panels',
    text: (shared) =>
      shared
        ? 'Boxes that hold Items. This Item sits in two Panels and is still one Item.'
        : 'Boxes that hold Items. One Item can sit in two Panels and is still one Item.',
  },
};

/** The example name a ghost tab carries, plainly not one of theirs. */
const EXAMPLE_NAME: Partial<Record<Level, string>> = { workspace: 'Second job', dashboard: 'Customer Northwind' };

/**
 * A copy of one of their own elements, drawn in the spotlight as an example: a tab
 * they could have, or an Item shown in a second Panel. Cloned from the real screen so
 * it carries their colours, with a dashed edge and a tag so nobody takes it for real.
 */
function Ghost({
  source,
  to,
  from,
  rename,
  width,
  style,
}: {
  source: HTMLElement;
  to: { top: number; left: number };
  from: { top: number; left: number };
  rename?: string | undefined;
  width?: number | undefined;
  style?: string | undefined;
}) {
  const holder = useRef<HTMLDivElement>(null);
  const [at, setAt] = useState<{ top: number; left: number; opacity: number }>({ ...from, opacity: 0 });
  useLayoutEffect(() => {
    const copy = source.cloneNode(true) as HTMLElement;
    copy.removeAttribute('href');
    copy.removeAttribute('aria-current');
    copy.classList.remove('active');
    copy.querySelectorAll('[role="button"], button').forEach((one) => one.remove());
    if (rename) {
      const walker = document.createTreeWalker(copy, NodeFilter.SHOW_TEXT);
      for (let node = walker.nextNode(); node; node = walker.nextNode()) {
        if (node.textContent?.trim()) {
          node.textContent = rename;
          break;
        }
      }
    }
    copy.style.width = width ? `${width}px` : '';
    holder.current?.replaceChildren(copy);
    const go = window.setTimeout(() => setAt({ ...to, opacity: 1 }), 120);
    return () => window.clearTimeout(go);
  }, [source, rename, width, to.top, to.left]);
  return (
    <div
      className="pointer-events-none absolute transition-all duration-700 ease-out"
      style={{ top: at.top, left: at.left, opacity: at.opacity }}
      inert
    >
      {/* Beside a tab, which sits at the top edge of the screen; above an Item row. */}
      <span
        className={`absolute whitespace-nowrap ${width ? '-top-5 left-0' : 'top-1/2 left-full ml-3 -translate-y-1/2'} rounded-full bg-accent px-2 py-0.5 text-[10px] font-medium text-on-accent`}
      >
        for example
      </span>
      <div
        ref={holder}
        className="rounded-md bg-surface outline-2 outline-dashed outline-offset-2 outline-accent"
        style={style ? Object.fromEntries(style.split(';').filter(Boolean).map((one) => one.split(':').map((part) => part.trim()))) : undefined}
      />
    </div>
  );
}

/** A curved dashed line between two copies of one Item. */
function Link({ a, b }: { a: Box; b: Box }) {
  const x1 = a.left + a.width;
  const y1 = a.top + a.height / 2;
  const x2 = b.left;
  const y2 = b.top + b.height / 2;
  const bend = Math.max(40, Math.abs(x2 - x1) / 2);
  return (
    <svg className="pointer-events-none absolute inset-0 size-full">
      <path
        d={`M ${x1} ${y1} C ${x1 + bend} ${y1}, ${x2 - bend} ${y2}, ${x2} ${y2}`}
        fill="none"
        stroke="var(--color-accent)"
        strokeWidth="2"
        strokeDasharray="6 5"
      />
    </svg>
  );
}

/**
 * On the Dashboards step, where there are several, the real tabs are stepped through
 * so the Panels change while the Inbox stays; it always ends on the tab it began on.
 */
function useWalkDashboards(active: boolean, onMoved: () => void) {
  useEffect(() => {
    if (!active) return;
    const tabs = [...document.querySelectorAll<HTMLAnchorElement>('nav[aria-label="Dashboards"] a')];
    if (tabs.length < 2) return;
    const start = tabs.findIndex((tab) => tab.getAttribute('aria-current') === 'page');
    const hrefs = tabs.map((tab) => tab.getAttribute('href')).slice(0, 4);
    const goTo = (href: string | null) => {
      document.querySelector<HTMLAnchorElement>(`nav[aria-label="Dashboards"] a[href="${href}"]`)?.click();
      window.setTimeout(onMoved, 80);
    };
    let at = Math.max(0, start);
    const timer = window.setInterval(() => {
      at = (at + 1) % hrefs.length;
      goTo(hrefs[at]!);
    }, 1400);
    return () => {
      window.clearInterval(timer);
      goTo(hrefs[Math.max(0, start)]!);
    };
  }, [active, onMoved]);
}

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

interface Example {
  source: HTMLElement;
  from: { top: number; left: number };
  to: { top: number; left: number };
  rename?: string;
  width?: number;
  style?: string;
  /** The two copies of one Item to draw a line between. */
  link?: [Box, Box];
}

/** A ghost tab after the last real one, for a level that shows a single tab. */
function ghostTab(level: Level, tabs: HTMLElement[], plus: HTMLElement | null, style?: string): Example | undefined {
  const last = tabs.at(-1);
  if (!last) return undefined;
  // After the +, so the example never sits over a real control.
  const rect = new DOMRect(
    last.getBoundingClientRect().left,
    last.getBoundingClientRect().top,
    (plus ?? last).getBoundingClientRect().right - last.getBoundingClientRect().left,
    last.getBoundingClientRect().height,
  );
  const source = tabs.find((tab) => tab.getAttribute('aria-current') === 'page') ?? last;
  return {
    source,
    from: { top: rect.top, left: rect.right - 24 },
    to: { top: rect.top, left: rect.right + 10 },
    rename: EXAMPLE_NAME[level]!,
    ...(style ? { style } : {}),
  };
}

/** Where each level is on screen now, an Item drawn in two Panels where there is one, and the example to draw. */
function measure(level: Level): { box: Box | null; each?: Box[]; shared: Box[]; example?: Example } {
  if (level === 'workspace') {
    const nav = document.querySelector<HTMLElement>('nav[aria-label="Workspaces"]');
    const tabs = nav ? [...nav.querySelectorAll<HTMLElement>('a[data-tab-id]')] : [];
    const example = ghostTab(level, tabs, document.querySelector('button[aria-label="Add a workspace"]'));
    return { box: nav ? boxOf([nav.getBoundingClientRect()]) : null, shared: [], ...(example ? { example } : {}) };
  }
  if (level === 'dashboard') {
    const nav = document.querySelector<HTMLElement>('nav[aria-label="Dashboards"]');
    const tabs = nav ? [...nav.querySelectorAll<HTMLElement>('a')] : [];
    // The tabs and their +, not the + Panel and menu that share the bar.
    const lit = [...tabs, ...document.querySelectorAll<HTMLElement>('button[aria-label="Add a dashboard"]')];
    const rects = lit.map((tab) => tab.getBoundingClientRect());
    // Several tabs are walked through for real; a single one gets an example beside it.
    const example = tabs.length === 1 ? ghostTab(level, tabs, document.querySelector('button[aria-label="Add a dashboard"]'), nav?.getAttribute('style') ?? undefined) : undefined;
    if (example) {
      const width = example.source.getBoundingClientRect().width + 140;
      rects.push(new DOMRect(example.to.left, example.to.top, width, rects[0]!.height));
    }
    return { box: boxOf(rects), shared: [], ...(example ? { example } : {}) };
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
  const shared = twice.flatMap((row) => boxOf([row.getBoundingClientRect()]) ?? []);
  if (shared.length >= 2 || cells.length < 2) return { box, each, shared };
  // No Item on two Panels: one of theirs flies into a second Panel, as an example.
  const visible = (el: HTMLElement) => {
    const r = el.getBoundingClientRect();
    return r.height > 0 && r.top >= 0 && r.bottom <= window.innerHeight;
  };
  const sourceCell = cells.find((cell) => [...cell.querySelectorAll<HTMLElement>('[data-item-id]')].some(visible));
  const source = sourceCell && [...sourceCell.querySelectorAll<HTMLElement>('[data-item-id]')].find(visible);
  const target = [...cells]
    .filter((cell) => cell !== sourceCell)
    .sort((a, b) => a.querySelectorAll('[data-item-id]').length - b.querySelectorAll('[data-item-id]').length)[0];
  if (!source || !target) return { box, each, shared };
  const from = source.getBoundingClientRect();
  const into = target.getBoundingClientRect();
  const to = { top: into.top + 64, left: into.left + 10 };
  const width = into.width - 20;
  return {
    box,
    each,
    shared,
    example: {
      source,
      from: { top: from.top, left: from.left },
      to,
      width,
      link: [
        { top: from.top, left: from.left, width: from.width, height: from.height },
        { top: to.top, left: to.left - 6, width, height: from.height },
      ],
    },
  };
}

function Spotlight({ making, onDone }: { making: Level; onDone: () => void }) {
  const [step, setStep] = useState(0);
  const level = ORDER[step]!;
  const [seen, setSeen] = useState(() => measure(level));
  const remeasure = useCallback(() => setSeen(measure(level)), [level]);
  useLayoutEffect(remeasure, [remeasure]);
  useWalkDashboards(level === 'dashboard', remeasure);
  const manyDashboards = document.querySelectorAll('nav[aria-label="Dashboards"] a').length > 1;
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
      {seen.shared.length >= 2 && <Link a={seen.shared[0]!} b={seen.shared[1]!} />}
      {seen.example && (
        <Ghost
          key={level}
          source={seen.example.source}
          from={seen.example.from}
          to={seen.example.to}
          rename={seen.example.rename}
          width={seen.example.width}
          style={seen.example.style}
        />
      )}
      {seen.example?.link && (
        <>
          <Link a={seen.example.link[0]} b={seen.example.link[1]} />
          {/* The real one pulses, so it reads as the same Item in a second place. */}
          <div className="pointer-events-none absolute animate-pulse rounded-md ring-2 ring-accent" style={seen.example.link[0]} />
        </>
      )}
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
        <p className="pt-1.5 text-ink-soft">{says.text(level === 'dashboard' ? manyDashboards : seen.shared.length > 0)}</p>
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
