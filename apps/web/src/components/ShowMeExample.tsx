import { useEffect, useLayoutEffect, useRef, useState, type CSSProperties } from 'react';
import { createPortal } from 'react-dom';
import { QueryClientProvider } from '@tanstack/react-query';
import { paintedWorkspace, shellColours, type WorkspaceSnapshot } from '@cockpit/shared';
import { useAppearance } from '../appearance';
import { useRoomForTheInbox } from '../roomForTheInbox';
import { LIVES, PRIVATE, WORK, exampleCache } from '../showMe/exampleCockpit';
import { SINGULAR, type Level } from './ShowMe';
import { InboxPanel } from './InboxPanel';
import { PanelBoard } from './PanelBoard';

/**
 * *Show me*, in each `+` window that makes a Workspace, a Dashboard or a Panel:
 * a framed example Cockpit, drawn by the real Inbox and Panels from made-up
 * content (`showMe/exampleCockpit.ts`), that says when each level is worth
 * having.
 *
 * **The person clicks; nothing moves by itself.** Each step lights what its
 * words are about, and the example's own tabs do what the real ones do: a
 * Workspace tab changes everything below it, a Dashboard tab only the Panels.
 *
 * **Inert, and in a cache of its own**: a press on an example row would send a
 * change for an Item that does not exist, and a read of it would ask the server
 * for a Workspace it does not have.
 */

const ORDER: Level[] = ['workspace', 'dashboard', 'panel'];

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

/** Which Dashboard each Workspace of the example opens on, as the real app keeps one per Workspace. */
const FIRST_DASHBOARDS: Record<string, number> = { [WORK.id]: 0, [PRIVATE.id]: 0 };
/** The podcast, where one Item sits in two Panels. */
const PODCAST = 2;

export default function ShowMeExample({ making, onDone }: { making: Level; onDone: () => void }) {
  // Made when the example opens and dropped with it: it is this example's alone, and holds nothing that needs closing
  // (no observer outlives the screen, and its reads are never collected on a timer).
  const [cache] = useState(() => exampleCache(new Date()));
  const appearance = useAppearance();
  // Where the Inbox has no room beside the Dashboards (a phone), the example leaves it out and gives the Panels the width.
  const room = useRoomForTheInbox();
  const [step, setStep] = useState(0);
  const level = ORDER[step]!;
  const [lifeId, setLifeId] = useState(PRIVATE.id);
  const [open, setOpen] = useState<Record<string, number>>(FIRST_DASHBOARDS);
  const life = LIVES.find((one) => one.id === lifeId)!;
  const snapshot = cache.getQueryData<WorkspaceSnapshot>(['snapshot', life.id])!;
  const dashboard = snapshot.dashboards[open[life.id] ?? 0]!;
  const theme = shellColours(paintedWorkspace(snapshot.workspace), appearance);

  // The Dashboards and Panels steps are about Private, so they open there; the
  // Panels step opens the podcast, which is where an Item sits in two Panels.
  useLayoutEffect(() => {
    if (level !== 'workspace') setLifeId(PRIVATE.id);
    if (level === 'panel') setOpen((now) => ({ ...now, [PRIVATE.id]: PODCAST }));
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
      setLit({
        top: tabs.top,
        left: Math.min(tabs.left, panels.left),
        width: panels.left + panels.width - Math.min(tabs.left, panels.left),
        height: panels.top + panels.height - tabs.top,
      });
    };
    measure();
    window.addEventListener('resize', measure);
    return () => window.removeEventListener('resize', measure);
  }, [level, lifeId, room, dashboard.id]);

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
    <div className="fixed inset-0 z-[70] bg-scrim/50 p-4" role="dialog" aria-modal="true" aria-label={`What a ${SINGULAR[making]} is`}>
      <div className="relative flex size-full flex-col overflow-hidden rounded-xl shadow-2xl ring-4 ring-white/70" style={shell}>
        {/* The Workspace tabs, drawn as the real header draws them. */}
        <header className="graphite flex shrink-0 items-end gap-3 px-3 pt-2" style={{ backgroundColor: theme.header, borderTop: `3px solid ${theme.tint}` }}>
          <span className="pb-2 text-sm font-semibold text-chrome-ink">Cockpit</span>
          <div ref={tabsRef} data-example-lit="workspaces" className="flex items-end gap-1">
            {LIVES.map((one) => {
              const on = one.id === life.id;
              const painted = paintedWorkspace({ color: one.color });
              return (
                <button
                  key={one.id}
                  type="button"
                  data-example-workspace={one.name}
                  aria-pressed={on}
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
        {/* The Dashboard tabs, drawn as the real bar draws them, starting over the Panels rather than the Inbox as in the real app. */}
        <div className={`shrink-0 pt-1 pr-3 ${room ? 'pl-[18rem]' : 'pl-3'}`} style={{ backgroundColor: theme.bar, '--tab-on': theme.ground, '--tab-mark': theme.tint } as CSSProperties}>
          <div ref={dashRef} data-example-lit="dashboards" className="inline-flex items-end gap-1">
            {snapshot.dashboards.map((one, index) => {
              const on = one.id === dashboard.id;
              return (
                <button
                  key={one.id}
                  type="button"
                  data-example-dashboard={one.name}
                  aria-pressed={on}
                  onClick={() => setOpen((now) => ({ ...now, [life.id]: index }))}
                  className={`shrink-0 whitespace-nowrap rounded-t-md px-2.5 pt-1 pb-1.5 text-sm ${on ? 'bg-[var(--tab-on)] font-medium text-ink shadow-tab-mark' : 'text-chrome-ink hover:bg-white/8'}`}
                >
                  {one.name}
                </button>
              );
            })}
          </div>
        </div>
        {/* The real Inbox and Panels, drawing the example from its own cache. Inert: a press on a row would send a change for an Item that does not exist. */}
        <QueryClientProvider client={cache}>
          <div className="flex min-h-0 flex-1 gap-4 p-4" inert data-example-body>
            {room && (
              <aside className="flex w-64 shrink-0 flex-col overflow-hidden rounded-md">
                <div className="px-4 pt-1 pb-2 text-xs font-semibold uppercase tracking-[0.11em] text-accent-deep">
                  Inbox <span className="pl-1 font-normal text-ink-faint">{life.mail.length}</span>
                </div>
                <div className="well min-h-0 flex-1 overflow-hidden" data-example-lit="inbox">
                  <InboxPanel key={life.id} workspaceId={life.id} />
                </div>
              </aside>
            )}
            <div ref={panelsRef} className="min-w-0 flex-1 overflow-hidden" data-example-lit="panels">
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
            data-example-ring={level}
            style={{ ...lit, boxShadow: '0 0 0 9999px color-mix(in srgb, var(--color-scrim) 45%, transparent)' }}
          />
        )}
        <div className="absolute right-4 bottom-4 w-[min(360px,calc(100%-2rem))] rounded-lg border border-shade/10 bg-surface p-4 text-sm text-ink shadow-lg">
          <div className="flex items-baseline gap-2">
            <div className="text-[15px] font-semibold">{says.title}</div>
            {level === making && (
              <span className="rounded-full bg-accent-tint px-2 py-0.5 text-[11px] text-accent-deep">you are adding one</span>
            )}
          </div>
          <p className="pt-1.5 text-ink-soft">{says.text}</p>
          <p className="pt-2 font-medium text-accent-deep">{says.tryIt}</p>
          <div className="flex items-center gap-2 pt-3">
            <span className="flex gap-1" role="img" aria-label={`Step ${step + 1} of ${ORDER.length}`}>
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

