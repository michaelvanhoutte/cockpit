import { Suspense, lazy, useState } from 'react';

/**
 * *Show me*, in each `+` window that makes a Workspace, a Dashboard or a Panel:
 * a button that opens a framed example Cockpit (`ShowMeExample.tsx`) saying when
 * each level is worth having. The window steps aside while it is open, keeping
 * what was typed, and comes back as it was.
 *
 * The example is drawn by the real Inbox and Panels, so it is a chunk of its own:
 * nothing on first paint needs it.
 */
const ShowMeExample = lazy(() => import('./ShowMeExample'));

export type Level = 'workspace' | 'dashboard' | 'panel';

export const SINGULAR: Record<Level, string> = { workspace: 'Workspace', dashboard: 'Dashboard', panel: 'Panel' };

/**
 * The *Show me* button and the example it opens. `making` is what the window
 * adds, and none where it offers no example (a Section, a rename).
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
        <span className="block text-sm font-semibold text-accent-deep">Show me what a {SINGULAR[making]} is</span>
        <span className="block text-xs text-ink-soft">An example Cockpit you can click through</span>
      </span>
    </button>
  ) : null;
  const example =
    making && showing ? (
      <Suspense fallback={null}>
        <ShowMeExample making={making} onDone={() => setShowing(false)} />
      </Suspense>
    ) : null;
  return { showing, button, example };
}
