import { Suspense, lazy, useState } from 'react';

/**
 * *Show me*, in each `+` window that makes a Workspace, a Dashboard or a Panel:
 * a button that opens a window with a still drawing of how Cockpit is organised
 * (`ShowMeConcept.tsx`), lit on the level being added. The `+` window steps aside
 * while it is open, keeping what was typed, and comes back as it was.
 *
 * Nothing on first paint needs the drawing, so it is a chunk of its own.
 */
const ShowMeConcept = lazy(() => import('./ShowMeConcept'));

export type Level = 'workspace' | 'dashboard' | 'panel';

/**
 * The *Show me* button and the window it opens. `making` is what the window
 * adds, and none where it offers no drawing (a Section, a rename).
 */
export function useShowMe(making: Level | undefined) {
  const [showing, setShowing] = useState(false);
  // A button of its own, not a link at the end of a sentence: it is the way to understand what is being made.
  const button = making ? (
    <button
      type="button"
      onClick={() => setShowing(true)}
      className="mt-3 flex w-full items-center gap-3 rounded-md border border-accent/40 bg-accent-tint px-3 py-2.5 text-left hover:border-accent hover:bg-accent/15 focus-visible:outline-2 focus-visible:outline-accent"
    >
      <span aria-hidden="true" className="flex size-8 shrink-0 items-center justify-center rounded-full bg-accent text-on-accent">
        <svg viewBox="0 0 16 16" className="ml-0.5 size-3.5" fill="currentColor">
          <path d="M4 2.5v11l9-5.5z" />
        </svg>
      </span>
      <span className="min-w-0">
        <span className="block text-sm font-semibold text-accent-deep">Show me how Cockpit is organised</span>
        <span className="block text-xs text-ink-soft">Workspaces, Dashboards and Panels in one picture</span>
      </span>
    </button>
  ) : null;
  const drawing =
    making && showing ? (
      <Suspense fallback={null}>
        <ShowMeConcept making={making} onDone={() => setShowing(false)} />
      </Suspense>
    ) : null;
  return { showing, button, drawing };
}
