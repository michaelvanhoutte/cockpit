import { useEffect, useLayoutEffect, useRef, useState, type ReactNode } from 'react';
import { createPortal } from 'react-dom';
import { VERB } from '../filingWords';

/**
 * What an Item let go on another Item asks: *Child of* it or *Merge into* it ("Brainstorming: cards on the whiteboard
 * can't be nested, combined or moved between boxes", issue 1830), drawn at the drop. One menu for the whiteboard's
 * cards and for the rows and cards of a list or a board ("Drag to nest: dropping a row on an Item always makes it a
 * child, with no way to merge it instead", issue 2113), so the surfaces cannot drift. Which entries show is decided by
 * the caller (`dropEntries`, `gestures.dropAnswers`).
 */
export type DropAnswer = 'inside' | 'merge';

export function DropMenu({
  at,
  name,
  answers,
  stageLine,
  onAnswer,
}: {
  /** Where the Item was let go. */
  at: { x: number; y: number };
  /** The Item it was let go on. */
  name: string;
  answers: readonly DropAnswer[];
  /** What going inside clears, said under *Child of* so the drop asks one question; null where it clears nothing. */
  stageLine?: string | null | undefined;
  /** The entry picked, or null where the menu was closed without one. */
  onAnswer: (answer: DropAnswer | null) => void;
}) {
  return (
    <Floating at={{ x: at.x + 4, y: at.y + 4 }} label="Dropped on an Item" onClose={() => onAnswer(null)}>
      {answers.includes('inside') && (
        <>
          <button type="button" role="menuitem" onClick={() => onAnswer('inside')} className={entryClass}>
            {VERB.parent} {name}
          </button>
          {stageLine && <p className="max-w-64 px-3 pb-1.5 text-xs text-ink-soft">{stageLine}</p>}
        </>
      )}
      {answers.includes('merge') && (
        <button type="button" role="menuitem" onClick={() => onAnswer('merge')} className={entryClass}>
          {VERB.merge} {name}
        </button>
      )}
      {answers.length === 0 && <p className="px-3 py-1.5 text-sm text-ink-faint">Nothing can be done with it here</p>}
    </Floating>
  );
}

/** A menu drawn at a press, moved back inside the window where it would spill out of it. */
export function Floating({ at, label, onClose, children }: { at: { x: number; y: number }; label: string; onClose: () => void; children: ReactNode }) {
  const menu = useRef<HTMLDivElement>(null);
  const [place, setPlace] = useState(at);
  useLayoutEffect(() => {
    const el = menu.current;
    if (!el) return;
    const { width, height } = el.getBoundingClientRect();
    setPlace({ x: Math.max(8, Math.min(at.x, window.innerWidth - width - 8)), y: Math.max(8, Math.min(at.y, window.innerHeight - height - 8)) });
  }, [at]);
  // The first entry takes the focus, so the keys below act on the menu and not on the rows under it; a field in the menu that took it first (a line's label) keeps it.
  useEffect(() => {
    const el = menu.current;
    if (el && !el.contains(document.activeElement)) el.querySelector<HTMLElement>('[role="menuitem"]')?.focus();
  }, []);
  useEffect(() => {
    // Captured on the window, ahead of the lists' and the board's own keys, and every key handled is claimed (preventDefault) so they stand down.
    const onKey = (event: KeyboardEvent) => {
      if (event.defaultPrevented || event.isComposing || event.ctrlKey || event.metaKey || event.altKey) return;
      // A field in the menu (a link's or line's label) keeps its own keys, Escape and Enter included.
      const typing = event.target instanceof HTMLElement && event.target.closest('input, textarea, select, [contenteditable="true"]');
      if (typing) return;
      const entries = [...(menu.current?.querySelectorAll<HTMLElement>('[role="menuitem"]') ?? [])];
      const at = entries.indexOf(document.activeElement as HTMLElement);
      const goTo = (next: number) => entries[(next + entries.length) % entries.length]?.focus();
      switch (event.key) {
        case 'Escape':
          // Claimed, so the selection held beside the board is not dropped by the same key.
          event.preventDefault();
          onClose();
          return;
        case 'ArrowDown':
          event.preventDefault();
          goTo(at + 1);
          return;
        case 'ArrowUp':
          event.preventDefault();
          goTo(at < 0 ? -1 : at - 1);
          return;
        case 'Home':
          event.preventDefault();
          goTo(0);
          return;
        case 'End':
          event.preventDefault();
          goTo(-1);
          return;
        case 'Enter':
        case ' ':
          // Picks the focused entry itself: a claimed key press would not click the button.
          if (at < 0) return;
          event.preventDefault();
          entries[at]?.click();
          return;
      }
    };
    window.addEventListener('keydown', onKey, true);
    return () => window.removeEventListener('keydown', onKey, true);
  }, [onClose]);
  return createPortal(
    <>
      <div className="fixed inset-0 z-floating" onPointerDown={onClose} onContextMenu={(event) => (event.preventDefault(), onClose())} />
      <div ref={menu} role="menu" aria-label={label} className="fixed z-floating min-w-48 rounded-md border border-shade/10 bg-surface p-1 shadow-lg" style={{ left: place.x, top: place.y }}>
        {children}
      </div>
    </>,
    document.body,
  );
}

export const entryClass = 'block w-full rounded px-3 py-1.5 text-left text-sm text-ink hover:bg-accent-tint hover:text-accent-deep';
