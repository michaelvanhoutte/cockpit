import { useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';

/**
 * POC (throwaway): *Show me* in each `+` window plays one worked example on the
 * real screen. The person's own tabs, Panels and Inbox are copied in place and
 * given made-up names from one life (Work and Private; in Private an Admin, a
 * volleyball club and a podcast; in the podcast its Guests, Topics, Locations),
 * so it looks like their app in their colours while the names say when each
 * level is worth having. Their own names (Dashboard 1, Panel 1) could not say that.
 */

export type Level = 'workspace' | 'dashboard' | 'panel';

const ORDER: Level[] = ['workspace', 'dashboard', 'panel'];

/** When to make another, the one line the `+` window keeps. */
export const WHEN_TO_MAKE_ONE: Record<Level, string> = {
  workspace: 'One for each part of your life you work in for hours at a time, like Work and Private.',
  dashboard: 'One for each thing you manage on its own, like a project, a club or a podcast.',
  panel: 'One for each kind of work in this Dashboard, like Guests, Topics and Locations for a podcast.',
};

const SAYS: Record<Level, { title: string; text: string }> = {
  workspace: {
    title: 'Workspaces',
    text: 'Where you work for hours at a time without the rest in sight: Work and Private here, or two customers kept fully apart. Switching swaps everything: the mail, the Dashboards, the Panels.',
  },
  dashboard: {
    title: 'Dashboards',
    text: 'Each thing you manage on its own, inside one Workspace. In Private: the admin, the volleyball club, the podcast. At work: one per bigger project. The mail stays; the Panels change.',
  },
  panel: {
    title: 'Panels',
    text: 'How the work inside one Dashboard is sorted. For the podcast: Guests, Topics, Locations. The episode with Sarah is both a guest and a location, so it sits in both.',
  },
};

// ---------------------------------------------------------------- the example

interface Panel {
  name: string;
  items: string[];
}
interface Dashboard {
  name: string;
  panels: Panel[];
}
interface Life {
  workspace: string;
  colour: string;
  mail: [subject: string, from: string][];
  dashboards: Dashboard[];
}

/** Marks the Item that sits in two Panels, to pulse it. */
const SHARED = 'Episode 12 with Sarah, at the old station';

const WORK: Life = {
  workspace: 'Work',
  colour: '#2f6f8f',
  mail: [
    ['Steering committee moved to Thursday', 'Outlook · Karen'],
    ['Falcon budget: final numbers', 'Outlook · Finance'],
    ['Candidate for the data role', 'Outlook · HR'],
    ['Re: supplier contract', 'Outlook · Legal'],
    ['Team lunch on Friday?', 'Teams · Tom'],
  ],
  dashboards: [
    {
      name: 'Project Falcon',
      panels: [
        { name: 'Waiting on others', items: ['Budget sign-off from Finance', 'Test results from the supplier'] },
        { name: 'Decisions', items: ['Go or no-go for the pilot', 'Which region first'] },
        { name: 'Next steering meeting', items: ['Show the new timeline', 'Ask for two more testers'] },
        { name: 'Risks', items: ['Supplier late again', 'Key tester on leave in May'] },
      ],
    },
    {
      name: 'Hiring',
      panels: [
        { name: 'Open roles', items: ['Data engineer', 'Project lead'] },
        { name: 'To interview', items: ['Anna, Tuesday', 'Kofi, Thursday'] },
        { name: 'Waiting on HR', items: ['Offer letter for Lena'] },
        { name: 'Onboarding', items: ['Laptop for Lena'] },
      ],
    },
    {
      name: 'Team',
      panels: [
        { name: 'One-to-ones', items: ['Tom: career plans', 'Mia: workload'] },
        { name: 'To discuss', items: ['Holiday rota'] },
        { name: 'Ideas', items: ['Demo day each month'] },
        { name: 'Praise', items: ['Mia fixed the release'] },
      ],
    },
  ],
};

const PRIVATE: Life = {
  workspace: 'Private',
  colour: '',
  mail: [
    ['Who drives on Saturday?', 'Gmail · Volleyball club'],
    ['Your tax return is ready to file', 'Gmail · Tax office'],
    ['Happy to be on the show!', 'Gmail · Sarah'],
    ['Car insurance renewal', 'Gmail · Insurer'],
    ['New kit has arrived', 'Gmail · Club secretary'],
  ],
  dashboards: [
    {
      name: 'Admin',
      panels: [
        { name: 'Bills to pay', items: ['Water bill', 'School trip'] },
        { name: 'Taxes', items: ['File the tax return', 'Find last year’s receipts'] },
        { name: 'Insurance', items: ['Compare car insurance'] },
        { name: 'House', items: ['Book the boiler service', 'Fix the gate'] },
      ],
    },
    {
      name: 'Volleyball club',
      panels: [
        { name: 'Matches', items: ['Saturday away game: drivers', 'Book the hall for the cup'] },
        { name: 'Volunteers', items: ['Bar shift on Sunday', 'Ask Jan to referee'] },
        { name: 'Kit and gear', items: ['Hand out the new kit'] },
        { name: 'Treasurer', items: ['Collect this season’s fees'] },
      ],
    },
    {
      name: 'Podcast',
      panels: [
        { name: 'Guests', items: [SHARED, 'Ask the mayor', 'Thank Omar for episode 11'] },
        { name: 'Topics', items: ['Why clubs need volunteers', 'Local food markets'] },
        { name: 'Locations', items: [SHARED, 'Library meeting room'] },
        { name: 'Equipment', items: ['Second microphone', 'Spare SD cards'] },
      ],
    },
  ],
};

interface Scene {
  life: Life;
  dashboard: number;
}

/** What the screen shows at a moment of each step; a step with several scenes plays them in turn. */
const SCENES: Record<Level, Scene[]> = {
  workspace: [
    { life: PRIVATE, dashboard: 2 },
    { life: WORK, dashboard: 0 },
  ],
  dashboard: [
    { life: PRIVATE, dashboard: 0 },
    { life: PRIVATE, dashboard: 1 },
    { life: PRIVATE, dashboard: 2 },
  ],
  panel: [{ life: PRIVATE, dashboard: 2 }],
};

// ---------------------------------------------------- copying the real screen

/** The colour actually painted behind an element, so a copy laid over it hides the original. */
function paintedBehind(element: Element | null): string {
  for (let at = element; at; at = at.parentElement) {
    const colour = getComputedStyle(at).backgroundColor;
    if (colour && colour !== 'transparent' && !colour.endsWith(', 0)')) return colour;
  }
  return getComputedStyle(document.body).backgroundColor;
}

/** A layer exactly over `over`, holding `copy`, opaque so the real one does not show through. */
function laidOver(over: Element, copy: HTMLElement): HTMLElement {
  const rect = over.getBoundingClientRect();
  const layer = document.createElement('div');
  Object.assign(layer.style, {
    position: 'absolute',
    top: `${rect.top}px`,
    left: `${rect.left}px`,
    width: `${rect.width}px`,
    height: `${rect.height}px`,
    overflow: 'hidden',
    background: paintedBehind(over.parentElement),
  });
  // A copy must never be found again as the real thing, by the next scene or by the spotlight.
  for (const one of [copy, ...copy.querySelectorAll('*')]) {
    one.removeAttribute('data-panel-cell');
    one.removeAttribute('data-inbox');
    one.removeAttribute('data-item-id');
    one.removeAttribute('id');
  }
  copy.removeAttribute('aria-label');
  copy.style.width = '100%';
  copy.style.height = '100%';
  copy.style.margin = '0';
  layer.append(copy);
  return layer;
}

/** The plainest real row on screen, copied as the shape of every example Item. */
function rowTemplate(): HTMLElement | null {
  const rows = [...document.querySelectorAll<HTMLElement>('[data-item-id]')];
  return rows.sort((a, b) => a.outerHTML.length - b.outerHTML.length)[0] ?? null;
}

function exampleRow(template: HTMLElement, title: string, meta: string): HTMLElement {
  const row = template.cloneNode(true) as HTMLElement;
  row.removeAttribute('data-item-id');
  const [first, second] = [...row.querySelectorAll<HTMLElement>('.truncate')];
  if (first) first.textContent = title;
  if (second) {
    second.textContent = meta;
    [...(second.parentElement?.children ?? [])].forEach((one) => one !== second && one.remove());
  }
  if (title === SHARED) row.classList.add('ring-2', 'ring-inset', 'ring-accent', 'animate-pulse');
  return row;
}

function exampleTabs(nav: HTMLElement, names: string[], active: number, colours?: string[]): HTMLElement {
  const copy = nav.cloneNode(true) as HTMLElement;
  const tabs = [...copy.querySelectorAll<HTMLElement>('a')];
  const model = tabs.find((tab) => tab.getAttribute('aria-current') === 'page') ?? tabs[0];
  if (!model) return copy;
  const anchor = tabs.at(-1)!.nextSibling;
  tabs.forEach((tab) => tab.remove());
  names.forEach((name, index) => {
    const tab = model.cloneNode(true) as HTMLElement;
    tab.removeAttribute('href');
    tab.querySelectorAll('[role="button"]').forEach((one) => one.remove());
    const walker = document.createTreeWalker(tab, NodeFilter.SHOW_TEXT);
    for (let node = walker.nextNode(); node; node = walker.nextNode()) {
      if (node.textContent?.trim()) {
        node.textContent = name;
        break;
      }
    }
    if (colours?.[index]) tab.style.backgroundColor = colours[index]!;
    if (index !== active) {
      tab.classList.remove('active');
      tab.removeAttribute('aria-current');
      if (colours) tab.style.opacity = '0.6';
    }
    copy.insertBefore(tab, anchor);
  });
  return copy;
}

function examplePanel(cell: HTMLElement, panel: Panel | undefined, template: HTMLElement | null): HTMLElement {
  const copy = cell.cloneNode(true) as HTMLElement;
  const heading = copy.querySelector('h3');
  const count = heading?.nextElementSibling;
  if (heading) heading.textContent = panel?.name ?? '';
  if (count) count.textContent = panel ? String(panel.items.length) : '';
  const well = copy.querySelector('[data-drag-scroll]');
  if (well) {
    const list = document.createElement('ul');
    if (template) panel?.items.forEach((item) => list.append(exampleRow(template, item, 'Own')));
    well.replaceChildren(list);
  }
  return copy;
}

function exampleInbox(inbox: HTMLElement, mail: Life['mail'], template: HTMLElement | null): HTMLElement {
  const copy = inbox.cloneNode(true) as HTMLElement;
  const list = copy.querySelector('ul');
  if (list && template) list.replaceChildren(...mail.map(([subject, from]) => exampleRow(template, subject, from)));
  // The count in the Inbox's heading, the first bare number above the list.
  const count = [...copy.querySelectorAll('span, div')].find((one) => one.children.length === 0 && /^\s*\d+\s*$/.test(one.textContent ?? ''));
  if (count) count.textContent = String(mail.length);
  return copy;
}

/** Lays the scene over the real screen; returns the layers to show. */
function dress(scene: Scene, template: HTMLElement | null): HTMLElement[] {
  const layers: HTMLElement[] = [];
  const { life } = scene;
  const dashboard = life.dashboards[scene.dashboard]!;
  const workspaces = document.querySelector<HTMLElement>('nav[aria-label="Workspaces"]');
  if (workspaces) {
    const active = life === WORK ? 0 : 1;
    const model = workspaces.querySelector<HTMLElement>('a[aria-current="page"]');
    const theirs = model?.style.backgroundColor ?? '';
    layers.push(laidOver(workspaces, exampleTabs(workspaces, [WORK.workspace, PRIVATE.workspace], active, [WORK.colour, theirs])));
  }
  const dashboards = document.querySelector<HTMLElement>('nav[aria-label="Dashboards"]');
  if (dashboards) {
    layers.push(laidOver(dashboards, exampleTabs(dashboards, life.dashboards.map((one) => one.name), scene.dashboard)));
  }
  // The whole column, so its heading's count is the example's too.
  const inbox = document.querySelector<HTMLElement>('[data-inbox]')?.closest<HTMLElement>('aside') ?? null;
  if (inbox) layers.push(laidOver(inbox, exampleInbox(inbox, life.mail, template)));
  [...document.querySelectorAll<HTMLElement>('[data-panel-cell]')].forEach((cell, index) => {
    layers.push(laidOver(cell, examplePanel(cell, dashboard.panels[index], template)));
  });
  return layers;
}

/** The example laid over the screen, moving through a step's scenes. */
function Dressing({ level }: { level: Level }) {
  const holder = useRef<HTMLDivElement>(null);
  const [at, setAt] = useState(0);
  const scenes = SCENES[level];
  useEffect(() => setAt(0), [level]);
  useEffect(() => {
    if (scenes.length < 2) return;
    const timer = window.setInterval(() => setAt((now) => (now + 1) % scenes.length), 2200);
    return () => window.clearInterval(timer);
  }, [scenes]);
  const scene = scenes[at % scenes.length]!;
  const paint = useCallback(() => {
    if (!holder.current) return;
    // The template is read from the real screen, never from a copy already laid over it.
    holder.current.replaceChildren(...dress(scene, rowTemplate()));
    // The copies fade in over an opaque ground, so the real screen never shows through mid-change.
    for (const layer of holder.current.children) {
      layer.firstElementChild?.animate([{ opacity: 0.2 }, { opacity: 1 }], { duration: 450, easing: 'ease-out' });
    }
  }, [scene]);
  useLayoutEffect(paint, [paint]);
  useEffect(() => {
    window.addEventListener('resize', paint);
    return () => window.removeEventListener('resize', paint);
  }, [paint]);
  return <div ref={holder} className="pointer-events-none absolute inset-0" inert />;
}

// ----------------------------------------------------------- the spotlight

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

const rectsOf = (selector: string) => [...document.querySelectorAll(selector)].map((one) => one.getBoundingClientRect());

/**
 * What each step lights: the part of the screen its words are about.
 * Workspaces: nothing dimmed, since switching one changes everything; the tabs ringed.
 * Dashboards: the tabs and the Panels under them, which change; the Inbox dimmed, since it stays.
 * Panels: the Panels, each ringed.
 */
function measure(level: Level): { box: Box | null; dim: boolean; ring?: Box; each?: Box[] } {
  const cells = rectsOf('[data-panel-cell]');
  if (level === 'workspace') {
    const ring = boxOf(rectsOf('nav[aria-label="Workspaces"]')) ?? undefined;
    return { box: { top: 0, left: 0, width: window.innerWidth, height: window.innerHeight }, dim: false, ...(ring ? { ring } : {}) };
  }
  if (level === 'dashboard') {
    return { box: boxOf([...rectsOf('nav[aria-label="Dashboards"]'), ...cells]), dim: true };
  }
  return { box: boxOf(cells), dim: true, each: cells.flatMap((cell) => boxOf([cell]) ?? []) };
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
  // Below what is lit where there is room, else in a corner: the right one while
  // everything is changing, the left one (over the dimmed Inbox) otherwise.
  const width = 360;
  const below = box.top + box.height + 16;
  const roomBelow = seen.dim && window.innerHeight - below > 220;
  const bubbleTop = roomBelow ? below : window.innerHeight - 250;
  const bubbleLeft = roomBelow
    ? Math.min(Math.max(16, box.left), window.innerWidth - 16 - width)
    : seen.dim
      ? 16
      : window.innerWidth - 16 - width;
  const bubbleWidth = !roomBelow && seen.dim && box.left - 28 >= 240 ? Math.min(width, box.left - 28) : width;
  const last = step === ORDER.length - 1;
  const says = SAYS[level];

  return createPortal(
    <div className="fixed inset-0 z-[70]" role="dialog" aria-modal="true" aria-label={says.title}>
      <Dressing level={level} />
      {/* The spotlight: the screen dimmed everywhere but here, moving from level to level. */}
      <div
        className={`pointer-events-none absolute rounded-lg transition-all duration-500 ease-out ${seen.dim ? 'ring-2 ring-accent' : ''}`}
        style={{ ...box, boxShadow: seen.dim ? '0 0 0 9999px rgb(0 0 0 / 0.6)' : 'none' }}
      />
      {seen.ring && (
        <div className="pointer-events-none absolute animate-pulse rounded-lg ring-2 ring-accent" style={seen.ring} />
      )}
      {/* Each Panel ringed on its own, so they read as separate boxes. */}
      {(seen.each ?? []).map((one, index) => (
        <div key={`p${index}`} className="pointer-events-none absolute rounded-md ring-1 ring-accent/70" style={one} />
      ))}
      <div className="pointer-events-none absolute top-3 left-1/2 -translate-x-1/2 rounded-full bg-ink px-3 py-1 text-xs text-surface shadow-lg">
        An example on your own screen: the names are made up
      </div>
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
        <p className="pt-1.5 text-ink-soft">{says.text}</p>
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

/** The *Show me* button and the spotlight it opens; the window hides while it runs. */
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
