import { useEffect, useRef, type RefObject } from 'react';
import * as Popover from '@radix-ui/react-popover';
import type { StageGroup } from '@cockpit/shared';

/**
 * *How did it end?* ("Endings: closing an Item records nothing about how it
 * ended", issue 1956), the popup beside the row, as the design canvas's *B ·
 * How did it end?*: the endings of the Panels the Item is filed on in two
 * columns - each list under its Panel's name where there are several - and
 * *Just done* beside *Esc = Just done*. Asked by every place a person marks
 * something done: the row's ✓, Status, the form and the selection bar. What a
 * choice does is the caller's, so this only reports it.
 *
 * **Escape is Just done, a press outside is no answer**: the ✓ was pressed on
 * purpose, so Escape finishes it plainly, and pressing elsewhere leaves the Item
 * as it was.
 */

const FRAME =
  'z-floating flex w-[340px] max-w-[calc(100vw-2rem)] flex-col gap-3 rounded-lg border border-shade/10 bg-surface p-4 text-sm text-ink shadow-lg';

const ENDING_BUTTON =
  'min-h-10 rounded-md border border-shade/20 bg-field px-2.5 py-2 text-left text-[13px] text-ink hover:border-accent hover:bg-accent-tint focus-visible:outline-2 focus-visible:outline-accent';

export interface EndingChoice {
  /** What is being closed and, after a dot, where it left from: *Northwind Labs · from Interviewing*, or *3 items*. */
  subtitle: string;
  /** The endings to offer, `endingChoicesOf`'s or what the picked Items share. */
  groups: readonly StageGroup[];
  /** An ending chosen, or null for *Just done*. */
  onChoose: (endingId: string | null) => void;
}

/** The question itself: the endings, then *Just done*. */
export function EndingChoices({ subtitle, groups, onChoose }: EndingChoice) {
  return (
    <>
      <div>
        <div className="text-[15px] font-semibold text-ink">How did it end?</div>
        <div className="mt-0.5 truncate text-xs text-ink-soft">{subtitle}</div>
      </div>
      {groups.map((group) => (
        <div key={group.panel ?? 'endings'} className="flex flex-col gap-1.5">
          {group.panel && (
            <div className="text-[11px] font-semibold tracking-[0.08em] text-accent-deep uppercase">{group.panel}</div>
          )}
          <div className="grid grid-cols-2 gap-1.5">
            {group.stages.map((ending) => (
              <button key={ending.id} type="button" onClick={() => onChoose(ending.id)} className={ENDING_BUTTON}>
                {ending.name}
              </button>
            ))}
          </div>
        </div>
      ))}
      <div className="flex items-center justify-between border-t border-shade/10 pt-2.5">
        <span className="text-xs text-ink-soft">Esc = Just done</span>
        <button
          type="button"
          onClick={() => onChoose(null)}
          className="min-h-9 rounded-md border border-shade/25 bg-surface px-3.5 py-2 text-[13px] text-ink-soft hover:text-ink focus-visible:outline-2 focus-visible:outline-accent"
        >
          Just done
        </button>
      </div>
    </>
  );
}

/**
 * The question opened beside `anchor`, which is the row or the control the
 * choice was made in. Closed by an answer, by Escape (which answers *Just done*)
 * and by a press outside (which answers nothing: `onCancel`).
 */
export function EndingQuestion({
  anchor,
  onCancel,
  ...choice
}: EndingChoice & { anchor: RefObject<HTMLElement | null>; onCancel: () => void }) {
  const content = useRef<HTMLDivElement>(null);
  // Asked from a menu, whose own return of the focus lands after this opens: the question takes it back, so Tab and Enter start in it.
  useEffect(() => {
    const frame = requestAnimationFrame(() => {
      if (content.current && !content.current.contains(document.activeElement)) content.current.querySelector('button')?.focus();
    });
    return () => cancelAnimationFrame(frame);
  }, []);
  return (
    <Popover.Root open onOpenChange={(open) => !open && onCancel()}>
      <Popover.Anchor virtualRef={anchor} />
      <Popover.Portal>
        <Popover.Content
          ref={content}
          role="dialog"
          aria-label="How did it end?"
          align="start"
          sideOffset={6}
          collisionPadding={8}
          className={FRAME}
          // A menu closing hands the focus back to its own control as this opens, which is not a step away from the question.
          onFocusOutside={(event) => event.preventDefault()}
          onEscapeKeyDown={(event) => {
            event.preventDefault();
            choice.onChoose(null);
          }}
          // Back to the control the choice was made from, there being no trigger of its own.
          onCloseAutoFocus={(event) => {
            event.preventDefault();
            const now = document.activeElement;
            if (now === null || now === document.body) anchor.current?.focus();
          }}
          // Drawn in a portal but inside the row in React's tree: what is pressed or typed here is the question's, never a click, key or swipe on the row.
          onClick={(event) => event.stopPropagation()}
          onDoubleClick={(event) => event.stopPropagation()}
          onPointerDown={(event) => event.stopPropagation()}
          onPointerUp={(event) => event.stopPropagation()}
          onKeyDown={(event) => {
            if (event.key !== 'Escape') event.stopPropagation();
          }}
        >
          <EndingChoices {...choice} />
        </Popover.Content>
      </Popover.Portal>
    </Popover.Root>
  );
}
