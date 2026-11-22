import * as Dialog from '@radix-ui/react-dialog';
import type { StatusPick } from '@cockpit/shared';
import type { StatusLine } from '../statusChoices';

/**
 * The bottom sheet a card on a phone's one-column board moves with, laid out as
 * the design canvas's *Phone · one column at a time*: *Status · <title>*, the
 * choices every Status menu offers (the board's own columns, `statusLines`), the
 * one the card stands at ticked, and the wait below a line ("Board view: a board
 * in a narrow Panel or on a phone has no room for its columns", issue 1897). A
 * phone has no drag, so this is the only way a card changes column there.
 */
export function StatusSheet({
  title,
  lines,
  standsAt,
  waiting,
  onPick,
  onWait,
  onStopWaiting,
  onClose,
}: {
  title: string;
  lines: readonly StatusLine[];
  /** The pick the card's column means, ticked; choosing it changes nothing. */
  standsAt: StatusPick | null;
  waiting: boolean;
  onPick: (pick: StatusPick, name: string) => void;
  onWait: () => void;
  onStopWaiting: () => void;
  onClose: () => void;
}) {
  const row = 'flex min-h-11 w-full items-center justify-between px-4 py-3 text-left text-[15px] text-ink focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-accent';
  return (
    <Dialog.Root open onOpenChange={(open) => !open && onClose()}>
      <Dialog.Portal>
        <Dialog.Overlay className="fixed inset-0 z-floating bg-scrim/40" />
        <Dialog.Content
          aria-describedby={undefined}
          onCloseAutoFocus={(event) => event.preventDefault()}
          className="fixed inset-x-0 bottom-0 z-floating flex max-h-[85dvh] flex-col rounded-t-2xl border-t border-shade/10 bg-surface pt-2 pb-[calc(1.5rem_+_var(--edge-bottom,0px))] shadow-lg"
        >
          <div className="mx-auto mt-1 mb-2.5 h-1 w-9 shrink-0 rounded-full bg-shade/20" aria-hidden="true" />
          <Dialog.Title className="truncate px-4 pb-2 text-xs font-normal text-ink-soft">Status · {title}</Dialog.Title>
          <div role="radiogroup" aria-label="Status" className="overflow-y-auto">
            {lines.map((line) => {
              if ('heading' in line) return null;
              const ticked = line.pick === standsAt;
              return (
                <button
                  key={line.pick}
                  type="button"
                  role="radio"
                  aria-checked={ticked}
                  onClick={() => {
                    onClose();
                    if (!ticked) onPick(line.pick, line.name);
                  }}
                  className={`${row} ${ticked ? 'font-semibold text-accent-deep' : ''}`}
                >
                  <span>{line.name}</span>
                  {ticked && <span aria-hidden="true">✓</span>}
                </button>
              );
            })}
          </div>
          <div className="my-1 h-px shrink-0 bg-shade/10" aria-hidden="true" />
          <button type="button" onClick={onWait} className={row}>
            {waiting ? 'Wait again…' : 'Wait for reply…'}
          </button>
          {waiting && (
            <button
              type="button"
              onClick={() => {
                onClose();
                onStopWaiting();
              }}
              className={row}
            >
              Stop waiting
            </button>
          )}
        </Dialog.Content>
      </Dialog.Portal>
    </Dialog.Root>
  );
}
