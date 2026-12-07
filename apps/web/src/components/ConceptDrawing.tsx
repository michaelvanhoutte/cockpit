import { useState, type ReactNode } from 'react';
import { WORKSPACE_THEMES } from '@cockpit/shared';
import type { Level } from './ShowMe';

/**
 * How Cockpit is organised, as one still drawing: Workspaces hold Dashboards,
 * Dashboards hold Panels, and one Item can sit on two Panels. Clicking a level
 * lights it and says what it is meant to hold.
 *
 * **A part of its own**, so *Show me*'s window (`ShowMeConcept.tsx`) and an empty
 * Dashboard can each draw it where they are, from the level they start on.
 *
 * **Made-up content, never the account's**: the drawing is the same for an
 * account with nothing in it and one with a thousand Items, and reads nothing.
 */

const SAYS: Record<Level, { title: string; text: string }> = {
  workspace: {
    title: 'Workspace',
    text: "Workspaces are where you work for hours at a time without the rest in sight: Work and Private, or two customers kept fully apart. While you work in one, you don't see the other. Each has its own mail, Dashboards and Panels.",
  },
  dashboard: {
    title: 'Dashboard',
    text: 'Dashboards are the projects, clubs and hobbies you look after inside one Workspace, each on a page of its own. In Private: the admin, the volleyball club, the podcast. At work: one per bigger project.',
  },
  panel: {
    title: 'Panel',
    text: 'Panels are how the work inside one Dashboard is sorted. For the podcast: Guests, Topics, Locations. One Item can sit on two Panels: the episode with Sarah is both a guest and a location, and stays one Item.',
  },
};

/** A colour the palette has, by its name, so each Workspace is dotted as a real one is. */
const tintOf = (name: (typeof WORKSPACE_THEMES)[number]['name']) => WORKSPACE_THEMES.find((theme) => theme.name === name)!.tint;

const PODCAST_PANELS = [
  { name: 'Guests', shared: true, rows: ['Ask the mayor', 'Thank Omar'] },
  { name: 'Topics', shared: false, rows: ['Local food markets', 'Volunteers'] },
  { name: 'Locations', shared: true, rows: ['Library room'] },
];

function Box({
  level,
  name,
  lit,
  pick,
  children,
  className = '',
}: {
  level: Level;
  /** Which one of its level this is, for a screen reader: there are two Workspaces, three Dashboards. */
  name: string;
  lit: Level;
  pick: (level: Level) => void;
  children: ReactNode;
  className?: string;
}) {
  const on = level === lit;
  return (
    <div
      role="button"
      tabIndex={0}
      aria-pressed={on}
      aria-label={`${SAYS[level].title}: ${name}`}
      onClick={(event) => {
        // A Panel inside the Podcast lights the Panels, not the Dashboard around it.
        event.stopPropagation();
        pick(level);
      }}
      onKeyDown={(event) => {
        if (event.key !== 'Enter' && event.key !== ' ') return;
        event.preventDefault();
        event.stopPropagation();
        pick(level);
      }}
      // Quiet by border alone, never by opacity, which would dim a lit Panel inside a quiet Dashboard.
      className={`cursor-pointer rounded-xl border-2 text-left focus-visible:outline-2 focus-visible:outline-accent ${on ? 'border-accent bg-accent/10' : 'border-dashed border-shade/25 hover:border-shade/50'} ${className}`}
    >
      {children}
    </div>
  );
}

function Tag({ children, on }: { children: ReactNode; on: boolean }) {
  return (
    <span className={`text-[11px] font-semibold uppercase tracking-[0.12em] ${on ? 'text-accent-deep' : 'text-ink-faint'}`}>{children}</span>
  );
}

function Row({ children, shared }: { children: ReactNode; shared?: boolean }) {
  return (
    <div className={`rounded-md px-2 py-1 text-xs ${shared ? 'bg-accent font-medium text-on-accent' : 'bg-shade/10 text-ink-soft'}`}>
      {children}
    </div>
  );
}

/** The drawing and, under it, what the lit level is meant to hold. `start` is the level lit when it opens. */
export function ConceptDrawing({ start }: { start: Level }) {
  const [lit, setLit] = useState<Level>(start);
  const ws = lit === 'workspace';
  const db = lit === 'dashboard';
  const pn = lit === 'panel';
  const box = { lit, pick: setLit };

  return (
    <>
      <div className="flex min-h-[300px] flex-1 gap-4 pt-4">
        {/* Work, beside: a whole other Workspace, only named. */}
        <Box level="workspace" name="Work" {...box} className="flex w-36 shrink-0 flex-col gap-2 p-3">
          <Tag on={ws}>Workspace</Tag>
          <div className="flex items-center gap-1.5 text-sm font-semibold">
            <span className="size-2 rounded-full" style={{ backgroundColor: tintOf('Teal') }} />
            Work
          </div>
          <div className="text-xs text-ink-faint">Its own mail, its own Dashboards.</div>
        </Box>

        {/* Private, open: its Dashboards, and the Podcast's Panels. */}
        <Box level="workspace" name="Private" {...box} className="flex min-w-0 flex-1 flex-col gap-3 p-3">
          <div className="flex items-baseline gap-3">
            <Tag on={ws}>Workspace</Tag>
            <div className="flex items-center gap-1.5 text-sm font-semibold">
              <span className="size-2 rounded-full" style={{ backgroundColor: tintOf('Violet') }} />
              Private
            </div>
          </div>
          <div className="flex min-h-0 flex-1 gap-3">
            <div className="flex w-32 shrink-0 flex-col gap-2">
              {['Admin', 'Volleyball club'].map((name) => (
                <Box key={name} level="dashboard" name={name} {...box} className="px-3 py-2 text-sm">
                  <Tag on={db}>Dashboard</Tag>
                  <div className="pt-0.5">{name}</div>
                </Box>
              ))}
            </div>
            <Box level="dashboard" name="Podcast" {...box} className="flex min-w-0 flex-1 flex-col gap-2 p-3">
              <div className="flex items-baseline gap-3">
                <Tag on={db}>Dashboard</Tag>
                <span className="text-sm font-semibold">Podcast</span>
              </div>
              <div className="grid min-h-0 flex-1 grid-cols-3 gap-2">
                {PODCAST_PANELS.map((panel) => (
                  <Box key={panel.name} level="panel" name={panel.name} {...box} className="flex flex-col gap-1.5 p-2">
                    <Tag on={pn}>Panel</Tag>
                    <div className="text-sm font-medium">{panel.name}</div>
                    {panel.shared && <Row shared={pn}>Episode with Sarah</Row>}
                    {panel.rows.map((row) => (
                      <Row key={row}>{row}</Row>
                    ))}
                  </Box>
                ))}
              </div>
            </Box>
          </div>
        </Box>
      </div>

      {/* What the lit level is meant to hold: a fixed height, so nothing moves as it changes. */}
      <div className="mt-4 h-20 shrink-0 overflow-auto rounded-lg bg-accent-tint px-4 py-3 text-left" aria-live="polite" data-concept-says>
        <p className="text-sm text-ink">{SAYS[lit].text}</p>
      </div>
    </>
  );
}
