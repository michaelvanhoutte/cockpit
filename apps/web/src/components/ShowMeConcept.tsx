import { useEffect } from 'react';
import { createPortal } from 'react-dom';
import { ConceptDrawing } from './ConceptDrawing';
import type { Level } from './ShowMe';

/**
 * *Show me*'s window: one fixed-size window holding the drawing of how Cockpit is
 * organised (`ConceptDrawing.tsx`), lit on the level being added. *Back to naming*
 * or Escape returns to the `+` window, which `NameQuestion` keeps as it was.
 */
export default function ShowMeConcept({ making, onDone }: { making: Level; onDone: () => void }) {
  useEffect(() => {
    const key = (event: KeyboardEvent) => event.key === 'Escape' && onDone();
    window.addEventListener('keydown', key);
    return () => window.removeEventListener('keydown', key);
  }, [onDone]);

  return createPortal(
    <div className="fixed inset-0 z-[70] flex items-center justify-center bg-scrim/50 p-4" role="dialog" aria-modal="true" aria-label="How Cockpit is organised">
      <div className="flex h-[560px] max-h-full w-[min(880px,100%)] flex-col overflow-auto rounded-xl border border-shade/10 bg-surface p-6 text-ink shadow-2xl">
        <div className="text-lg font-semibold">How Cockpit is organised</div>
        <p className="pt-0.5 text-sm text-ink-faint">Click a Workspace, a Dashboard or a Panel.</p>
        <ConceptDrawing start={making} />
        <div className="flex justify-end pt-4">
          <button
            type="button"
            autoFocus
            onClick={onDone}
            className="rounded-md bg-accent px-3.5 py-1.5 text-sm font-medium text-on-accent hover:bg-accent-hover"
          >
            Back to naming
          </button>
        </div>
      </div>
    </div>,
    document.body,
  );
}
