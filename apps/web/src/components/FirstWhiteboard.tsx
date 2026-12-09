import { useState } from 'react';
import { WHITEBOARD_GUIDE } from '@cockpit/shared';
import { useHint } from '../tour/useHint';

/**
 * The first whiteboard an account opens at a desk says what it is for and the three things to try ("Getting started: a
 * first whiteboard and a first "How did it end?" say nothing about what they are for…", issue 2204), once, beside the
 * column the rows come from. *Got it* closes it at once and settles the `whiteboard` guide.
 */
export default function FirstWhiteboard({ workspaceId }: { workspaceId: string }) {
  const hint = useHint(WHITEBOARD_GUIDE, workspaceId);
  const [open, setOpen] = useState(true);
  if (!hint.shown || !open) return null;
  return (
    <div
      role="note"
      aria-label="Your first whiteboard"
      className="absolute top-3 left-3 z-30 w-[22rem] max-w-[calc(100%-1.5rem)] rounded-lg border border-shade/10 bg-surface p-4 text-sm text-ink shadow-lg"
    >
      <div className="text-[15px] font-semibold">A whiteboard is for thinking it through</div>
      <p className="pt-1 text-ink-soft">Lay your Items out, group them and show how they connect.</p>
      <ol className="list-decimal space-y-1.5 pt-2.5 pl-5">
        <li>
          <b>Drag a row</b> from the column on the left onto the board. It becomes a card, which files the Item here as
          well as where it was.
        </li>
        <li>
          <b>Draw box</b> above, then drag on the board, to group cards.
        </li>
        <li>
          <b>Link two Items</b>: drag from the dot on a card&rsquo;s side to another card. The link shows on every
          board holding both.
        </li>
      </ol>
      <div className="flex justify-end pt-3">
        <button
          type="button"
          onClick={() => {
            setOpen(false);
            hint.settle();
          }}
          className="rounded-md bg-accent px-3 py-1.5 text-sm font-medium text-on-accent hover:bg-accent-hover"
        >
          Got it
        </button>
      </div>
    </div>
  );
}
