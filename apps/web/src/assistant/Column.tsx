import type { ReactNode } from 'react';

/** The assistant's column: beside the Dashboard at a desk, the whole screen on a phone. */
export function Column({ onNew, onClose, wide, children }: { onNew?: () => void; onClose: () => void; wide?: boolean | undefined; children: ReactNode }) {
  return (
    <aside
      data-assistant=""
      aria-label="Assistant"
      className={`fixed inset-0 z-40 flex min-h-0 flex-col overflow-hidden bg-card pb-[var(--edge-bottom)] pt-[var(--edge-top)] md:static md:z-auto md:rounded-xl md:border md:border-shade/10 md:p-0 ${wide ? 'md:min-w-0 md:flex-1' : 'md:w-96 md:shrink-0 xl:w-105'}`}
    >
      <div className="flex shrink-0 items-center gap-1 border-b border-shade/10 px-3 py-2">
        <h2 className="flex-1 text-sm font-semibold text-ink-strong">Assistant</h2>
        {onNew && (
          <button type="button" className={iconButton} title="New conversation" aria-label="New conversation" onClick={onNew}>
            +
          </button>
        )}
        <button type="button" className={iconButton} title="Close (A)" aria-label="Close the assistant" onClick={onClose}>
          ✕
        </button>
      </div>
      {children}
    </aside>
  );
}

const iconButton =
  'inline-flex size-7 items-center justify-center rounded-lg text-ink-soft hover:bg-shade/5 focus-visible:outline-2 focus-visible:outline-accent max-md:size-10';

/** Why something did not work, and the way to have it tried again where that can help. */
export function Trouble({ children, onAgain, label = 'Try again' }: { children: ReactNode; onAgain?: (() => void) | undefined; label?: string | undefined }) {
  return (
    <p role="status" className="text-xs text-over-ink">
      {children}
      {onAgain && (
        <>
          {' '}
          <button type="button" className="underline" onClick={onAgain}>
            {label}
          </button>
        </>
      )}
    </p>
  );
}
