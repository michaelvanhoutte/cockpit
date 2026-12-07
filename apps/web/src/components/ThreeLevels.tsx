import { useEffect, useLayoutEffect, useRef, useState, type CSSProperties } from 'react';
import { createPortal } from 'react-dom';
import { QueryClient, QueryClientProvider, useQueryClient } from '@tanstack/react-query';
import {
  paintedWorkspace,
  shellColours,
  type Dashboard,
  type Filing,
  type Item,
  type Panel,
  type WorkspaceSnapshot,
} from '@cockpit/shared';
import { useAppearance } from '../appearance';
import { InboxPanel } from './InboxPanel';
import { PanelBoard } from './PanelBoard';

/**
 * POC (throwaway): *Show me* in each `+` window opens a clean example Cockpit,
 * drawn by the real Inbox and Panels from made-up data in a cache of its own, so
 * nothing in it is the person's and nothing in it can be saved. One example life
 * (Work and Private; in Private an Admin, a volleyball club and a podcast; in the
 * podcast its Guests, Topics, Locations) says when each level is worth having.
 * Nothing moves by itself: the person clicks the tabs and sees what changes.
 */

export type Level = 'workspace' | 'dashboard' | 'panel';

const ORDER: Level[] = ['workspace', 'dashboard', 'panel'];

/** When to make another, the one line the `+` window keeps. */
export const WHEN_TO_MAKE_ONE: Record<Level, string> = {
  workspace: 'One for each part of your life you work in for hours at a time, like Work and Private.',
  dashboard: 'One for each thing you manage on its own, like a project, a club or a podcast.',
  panel: 'One for each kind of work in this Dashboard, like Guests, Topics and Locations for a podcast.',
};

const SINGULAR: Record<Level, string> = { workspace: 'Workspace', dashboard: 'Dashboard', panel: 'Panel' };

// ---------------------------------------------------------------- the example

interface ExamplePanel {
  name: string;
  items: string[];
}
interface ExampleLife {
  id: string;
  name: string;
  color: string;
  mail: string[];
  dashboards: { name: string; panels: ExamplePanel[] }[];
}

const SHARED = 'Episode 12 with Sarah, at the old station';

const WORK: ExampleLife = {
  id: 'example-work',
  name: 'Work',
  color: '#3f8f78',
  mail: [
    'Steering committee moved to Thursday',
    'Falcon budget: final numbers',
    'Candidate for the data role',
    'Re: supplier contract',
  ],
  dashboards: [
    {
      name: 'Project Falcon',
      panels: [
        { name: 'Waiting on others', items: ['Budget sign-off from Finance', 'Test results from the supplier'] },
        { name: 'Decisions', items: ['Go or no-go for the pilot', 'Which region first'] },
        { name: 'Next steering meeting', items: ['Show the new timeline', 'Ask for two more testers'] },
      ],
    },
    {
      name: 'Hiring',
      panels: [
        { name: 'Open roles', items: ['Data engineer', 'Project lead'] },
        { name: 'To interview', items: ['Anna, Tuesday', 'Kofi, Thursday'] },
        { name: 'Onboarding', items: ['Laptop for Lena'] },
      ],
    },
  ],
};

const PRIVATE: ExampleLife = {
  id: 'example-private',
  name: 'Private',
  color: '#6f62b5',
  mail: ['Who drives on Saturday?', 'Your tax return is ready to file', 'Happy to be on the show!', 'Car insurance renewal'],
  dashboards: [
    {
      name: 'Admin',
      panels: [
        { name: 'Bills to pay', items: ['Water bill', 'School trip'] },
        { name: 'Taxes', items: ['File the tax return', 'Find last year’s receipts'] },
        { name: 'House', items: ['Book the boiler service', 'Fix the gate'] },
      ],
    },
    {
      name: 'Volleyball club',
      panels: [
        { name: 'Matches', items: ['Saturday away game: drivers', 'Book the hall for the cup'] },
        { name: 'Volunteers', items: ['Bar shift on Sunday', 'Ask Jan to referee'] },
        { name: 'Kit and gear', items: ['Hand out the new kit'] },
      ],
    },
    {
      name: 'Podcast',
      panels: [
        { name: 'Guests', items: [SHARED, 'Ask the mayor', 'Thank Omar for episode 11'] },
        { name: 'Topics', items: ['Why clubs need volunteers', 'Local food markets'] },
        { name: 'Locations', items: [SHARED, 'Library meeting room'] },
      ],
    },
  ],
};

const LIVES = [WORK, PRIVATE];

/**
 * The life as a Workspace's read, shaped on the person's own read so every field the
 * screen expects is there, with everything that is theirs replaced or emptied.
 */
function snapshotOf(life: ExampleLife, base: WorkspaceSnapshot): WorkspaceSnapshot {
  const itemModel = base.items[0];
  const panelModel = base.panels[0];
  const now = new Date().toISOString();
  const byTitle = new Map<string, Item>();
  const itemFor = (title: string): Item => {
    const held = byTitle.get(title);
    if (held) return held;
    const item = {
      ...(itemModel as Item),
      id: `${life.id}-item-${byTitle.size}`,
      workspaceId: life.id,
      workspaceDecided: true,
      source: 'internal',
      sourceId: null,
      sourceLink: null,
      sender: null,
      title,
      description: null,
      capturedMessage: null,
      proposedPanelId: null,
      filingSuggestions: null,
      completedAt: null,
      startedAt: null,
      waitingSince: null,
      stageId: null,
      endingId: null,
      dueDate: null,
      priority: null,
      unseen: false,
      childrenCount: 0,
      childrenDone: 0,
      createdAt: now,
      updatedAt: now,
    } as Item;
    byTitle.set(title, item);
    return item;
  };
  const dashboards: Dashboard[] = [];
  const panels: Panel[] = [];
  const filings: Filing[] = [];
  life.mail.forEach(itemFor);
  life.dashboards.forEach((one, d) => {
    const dashboardId = `${life.id}-d${d}`;
    dashboards.push({ id: dashboardId, tenantId: base.workspace.tenantId, workspaceId: life.id, name: one.name });
    one.panels.forEach((panel, p) => {
      const panelId = `${dashboardId}-p${p}`;
      panels.push({ ...(panelModel as Panel), id: panelId, dashboardId, name: panel.name, filter: null, sort: null } as Panel);
      panel.items.forEach((title, position) => filings.push({ panelId, itemId: itemFor(title).id, position } as Filing));
    });
  });
  return {
    ...base,
    workspace: { ...base.workspace, id: life.id, name: life.name, color: life.color },
    items: [...byTitle.values()],
    finishedItemsLeftOut: 0,
    closedCounts: [],
    dashboards,
    panels,
    layouts: [],
    filings,
    children: [],
    associations: [],
    attachments: [],
    additions: [],
    conversations: [],
    duplicates: [],
    agentRuns: [],
    series: [],
    whiteboards: undefined,
    generatedAt: now,
  } as WorkspaceSnapshot;
}

/**
 * A cache of its own holding the example's reads, so the real Inbox and Panels draw
 * it without a call to the server; the person's other reads are copied in for
 * whatever else a row asks about. Marked as just read far into the future, so it is
 * never read again.
 */
function exampleCache(outer: QueryClient): QueryClient | null {
  {
    const base = outer
      .getQueriesData<WorkspaceSnapshot>({ queryKey: ['snapshot'] })
      .map(([, data]) => data)
      .find((data) => data && data.items.length > 0 && data.panels.length > 0);
    if (!base) return null;
    const cache = new QueryClient({
      defaultOptions: { queries: { retry: false, refetchOnWindowFocus: false, refetchOnReconnect: false } },
    });
    const later = Date.now() + 24 * 60 * 60 * 1000;
    for (const query of outer.getQueryCache().getAll()) {
      if (query.queryKey[0] !== 'snapshot' && query.state.data !== undefined) {
        cache.setQueryData(query.queryKey, query.state.data, { updatedAt: later });
      }
    }
    for (const life of LIVES) cache.setQueryData(['snapshot', life.id], snapshotOf(life, base), { updatedAt: later });
    return cache;
  }
}

// --------------------------------------------------------- the example screen

const SAYS: Record<Level, { title: string; text: string; tryIt: string }> = {
  workspace: {
    title: 'Workspaces',
    text: "Workspaces are where you work for hours at a time without the rest in sight. E.g. Work and Private, or two customers kept fully apart. While you work on one, you don't care about the actions of the other. Each has its own mail, Dashboards and Panels.",
    tryIt: 'Click Work, then Private, and watch everything below change.',
  },
  dashboard: {
    title: 'Dashboards',
    text: 'Dashboards are the projects, clubs and hobbies you look after inside one Workspace, each on a page of its own. In Private: the admin, the volleyball club, the podcast. At work: one per bigger project.',
    tryIt: 'Click Volleyball club, then Podcast. The Inbox stays; the Panels change.',
  },
  panel: {
    title: 'Panels',
    text: 'Panels are how the work inside one Dashboard is sorted. For the podcast: Guests, Topics, Locations.',
    tryIt: 'The episode with Sarah is both a guest and a location, so it sits in both Panels. It is one Item.',
  },
};

interface Lit {
  top: number;
  left: number;
  width: number;
  height: number;
}

function litBox(element: HTMLElement | null): Lit | null {
  if (!element) return null;
  const rect = element.getBoundingClientRect();
  return { top: rect.top - 4, left: rect.left - 4, width: rect.width + 8, height: rect.height + 8 };
}

function ExampleScreen({ making, cache, onDone }: { making: Level; cache: QueryClient; onDone: () => void }) {
  const appearance = useAppearance();
  const [step, setStep] = useState(0);
  const level = ORDER[step]!;
  const [lifeId, setLifeId] = useState(PRIVATE.id);
  // Each Workspace keeps the Dashboard last opened in it, as the real app does.
  const [open, setOpen] = useState<Record<string, number>>({ [WORK.id]: 0, [PRIVATE.id]: 0 });
  const life = LIVES.find((one) => one.id === lifeId)!;
  const snapshot = cache.getQueryData<WorkspaceSnapshot>(['snapshot', life.id])!;
  const dashboard = snapshot.dashboards[open[life.id] ?? 0]!;
  const theme = shellColours(paintedWorkspace(snapshot.workspace), appearance);

  // The Dashboards and Panels steps are about Private, so they open there; the
  // Panels step opens the podcast, which is where an Item sits in two Panels.
  useEffect(() => {
    if (level !== 'workspace') setLifeId(PRIVATE.id);
    if (level === 'panel') setOpen((now) => ({ ...now, [PRIVATE.id]: 2 }));
  }, [level]);

  const tabsRef = useRef<HTMLDivElement>(null);
  const dashRef = useRef<HTMLDivElement>(null);
  const panelsRef = useRef<HTMLDivElement>(null);
  const [lit, setLit] = useState<Lit | null>(null);
  useLayoutEffect(() => {
    // The Dashboards step lights the tabs and the Panels under them, which are what change; the Inbox stays dim.
    const measure = () => {
      if (level === 'workspace') return setLit(litBox(tabsRef.current));
      const panels = litBox(panelsRef.current);
      const tabs = litBox(dashRef.current);
      if (level === 'panel' || !panels || !tabs) return setLit(panels);
      setLit({ top: tabs.top, left: Math.min(tabs.left, panels.left), width: panels.left + panels.width - Math.min(tabs.left, panels.left), height: panels.top + panels.height - tabs.top });
    };
    measure();
    window.addEventListener('resize', measure);
    return () => window.removeEventListener('resize', measure);
  }, [level, lifeId]);

  useEffect(() => {
    const key = (event: KeyboardEvent) => {
      if (event.key === 'Escape') onDone();
      if (event.key === 'ArrowRight') setStep((now) => Math.min(now + 1, ORDER.length - 1));
      if (event.key === 'ArrowLeft') setStep((now) => Math.max(now - 1, 0));
    };
    window.addEventListener('keydown', key);
    return () => window.removeEventListener('keydown', key);
  }, [onDone]);

  const says = SAYS[level];
  const last = step === ORDER.length - 1;
  const shell = {
    backgroundColor: theme.ground,
    '--ground': theme.ground,
    '--tint': theme.tint,
    '--color-accent': theme.accent,
    '--color-accent-deep': theme.accentDeep,
    '--color-on-accent': theme.onAccent,
    '--color-accent-hover': theme.accentHover,
    '--color-accent-soft': theme.accentSoft,
    '--color-accent-tint': theme.accentTint,
  } as CSSProperties;

  return createPortal(
    <div className="fixed inset-0 z-[70] bg-black/50 p-4" role="dialog" aria-modal="true" aria-label={`What a ${SINGULAR[making]} is`}>
      <div className="relative flex size-full flex-col overflow-hidden rounded-xl shadow-2xl ring-4 ring-white/70" style={shell}>
        {/* The Workspace tabs, drawn as the real header draws them. */}
        <header className="graphite flex shrink-0 items-end gap-3 px-3 pt-2" style={{ backgroundColor: theme.header, borderTop: `3px solid ${theme.tint}` }}>
          <span className="pb-2 text-sm font-semibold text-chrome-ink">Cockpit</span>
          <div ref={tabsRef} className="flex items-end gap-1">
            {LIVES.map((one) => {
              const on = one.id === life.id;
              const painted = paintedWorkspace({ color: one.color });
              return (
                <button
                  key={one.id}
                  type="button"
                  onClick={() => setLifeId(one.id)}
                  className={`shrink-0 whitespace-nowrap rounded-t-lg px-3 pt-1.5 pb-2 text-sm font-medium ${on ? 'text-chrome-ink shadow-tab-mark' : 'text-chrome-ink-faint hover:bg-white/10 hover:text-chrome-ink'}`}
                  style={{ ...(on ? { backgroundColor: painted.bar } : {}), '--tab-mark': `color-mix(in srgb, ${one.color} 70%, white)` } as CSSProperties}
                >
                  <span className="mr-1.5 inline-block size-2 rounded-full align-middle" style={{ backgroundColor: one.color }} />
                  {one.name}
                </button>
              );
            })}
          </div>
          <span className="flex-1" />
          <span className="mb-2 rounded-full bg-white/15 px-2.5 py-0.5 text-xs font-medium text-chrome-ink">Example</span>
        </header>
        {/* The Dashboard tabs, drawn as the real bar draws them. */}
        {/* Starting over the Panels rather than the Inbox, as in the real app, where the Inbox sits beside every Dashboard. */}
        <div className="shrink-0 pt-1 pr-3 pl-[18rem]" style={{ backgroundColor: theme.bar, '--tab-on': theme.ground, '--tab-mark': theme.tint } as CSSProperties}>
          <div ref={dashRef} className="inline-flex items-end gap-1">
            {snapshot.dashboards.map((one, index) => {
              const on = one.id === dashboard.id;
              return (
                <button
                  key={one.id}
                  type="button"
                  onClick={() => setOpen((now) => ({ ...now, [life.id]: index }))}
                  className={`shrink-0 whitespace-nowrap rounded-t-md px-2.5 pt-1 pb-1.5 text-sm ${on ? 'bg-[var(--tab-on)] font-medium text-ink shadow-tab-mark' : 'text-chrome-ink hover:bg-white/8'}`}
                >
                  {one.name}
                </button>
              );
            })}
          </div>
        </div>
        {/* The real Inbox and Panels, drawing the example from its own cache. Inert:
            a press on a row would send a change for an Item that does not exist. */}
        <QueryClientProvider client={cache}>
          <div className="flex min-h-0 flex-1 gap-4 p-4" inert>
            <aside className="flex w-64 shrink-0 flex-col overflow-hidden rounded-md">
              <div className="px-4 pt-1 pb-2 text-xs font-semibold uppercase tracking-[0.11em] text-accent-deep">
                Inbox <span className="pl-1 font-normal text-ink-faint">{life.mail.length}</span>
              </div>
              <div className="well min-h-0 flex-1 overflow-hidden">
                <InboxPanel key={life.id} workspaceId={life.id} />
              </div>
            </aside>
            <div ref={panelsRef} className="min-w-0 flex-1 overflow-hidden">
              <PanelBoard
                key={dashboard.id}
                workspaceId={life.id}
                dashboard={dashboard}
                dashboards={snapshot.dashboards}
                panels={snapshot.panels.filter((panel) => panel.dashboardId === dashboard.id)}
                panelsInWorkspace={snapshot.panels}
                layouts={snapshot.layouts}
                items={snapshot.items}
                filings={snapshot.filings}
                attachments={[]}
                agentRuns={[]}
                childRows={[]}
                stageLists={snapshot.stageLists}
              />
            </div>
          </div>
        </QueryClientProvider>
        {/* What the step is about, ringed; the rest of the example a little quieter. */}
        {lit && (
          <div
            className="pointer-events-none fixed rounded-lg outline-2 outline-white transition-all duration-300 ease-out"
            style={{ ...lit, boxShadow: '0 0 0 9999px rgb(0 0 0 / 0.45)' }}
          />
        )}
        <div className="absolute right-4 bottom-4 w-[360px] rounded-lg border border-shade/10 bg-surface p-4 text-sm text-ink shadow-lg">
          <div className="flex items-baseline gap-2">
            <div className="text-[15px] font-semibold">{says.title}</div>
            {level === making && (
              <span className="rounded-full bg-accent-tint px-2 py-0.5 text-[11px] text-accent-deep">you are adding one</span>
            )}
          </div>
          <p className="pt-1.5 text-ink-soft">{says.text}</p>
          <p className="pt-2 font-medium text-accent-deep">{says.tryIt}</p>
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
      </div>
    </div>,
    document.body,
  );
}

/** The *Show me* button and the example it opens; the window hides while it is open. */
export function useShowMe(making: Level | undefined) {
  const [showing, setShowing] = useState(false);
  const outer = useQueryClient();
  // Built when pressed, from the reads held then, and fresh each time.
  const [cache, setCache] = useState<QueryClient | null>(null);
  // A button of its own, not a link at the end of a sentence: it is the way to understand what is being made.
  const link =
    making ? (
      <button
        type="button"
        onClick={() => {
          const built = exampleCache(outer);
          if (!built) return;
          setCache(built);
          setShowing(true);
        }}
        className="mt-3 flex w-full items-center gap-3 rounded-md border border-accent/40 bg-accent-tint px-3 py-2.5 text-left hover:border-accent hover:bg-accent/15 focus-visible:outline-2 focus-visible:outline-accent"
      >
        <span aria-hidden="true" className="flex size-8 shrink-0 items-center justify-center rounded-full bg-accent text-on-accent">
          <svg viewBox="0 0 16 16" className="ml-0.5 size-3.5" fill="currentColor">
            <path d="M4 2.5v11l9-5.5z" />
          </svg>
        </span>
        <span className="min-w-0">
          <span className="block text-sm font-semibold text-accent-deep">Show me what a {SINGULAR[making]} is</span>
          <span className="block text-xs text-ink-soft">An example Cockpit you can click through</span>
        </span>
      </button>
    ) : null;
  const spotlight =
    making && showing && cache ? <ExampleScreen making={making} cache={cache} onDone={() => setShowing(false)} /> : null;
  return { showing, link, spotlight };
}
