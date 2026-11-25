import * as AlertDialog from '@radix-ui/react-alert-dialog';

/**
 * Asked when a row is dropped onto a panel it did not come from, while it is on
 * a panel already ("Ask whether to move an item to a panel or add it to one",
 * issue 142).
 *
 * **Both answers are reasonable, which is why it is asked.** The same thing to
 * do can genuinely belong on *Project Falcon* and on *Anna* at once — that is
 * the whole reason a panel is a view over one shared list rather than a folder —
 * and a drag says nothing about which of the two was meant. Guessing would
 * silently take an item off a panel somebody else's dashboard shows.
 *
 * **A drop from the Inbox is not asked**, and that is a consequence of the model
 * rather than a case left out: the Inbox is what is filed nowhere, so there is
 * no answer that leaves it there.
 *
 * An alert dialog, like the delete question and unlike the picker: the change is
 * already half made — the row was let go — so this demands an answer rather than
 * being one choice among many. Escape and Cancel are the two ways to say no, and
 * pressing outside is deliberately not one.
 */
export function MoveOrAddQuestion({
  itemTitle,
  panelName,
  open,
  onMove,
  onAdd,
  onCancel,
  refusal,
  busy = false,
  leaves,
  several,
  loses,
  addBlocked,
}: {
  /** Why *Add* is not offered, said under it: the Panel dropped on follows another stage list than the Item does ("One flow per Item", issue 1994). */
  addBlocked?: string | null | undefined;
  /** How many rows were let go together, where it is a selection: one answer for all of them (issue 1217). */
  several?: number;
  /** The stage the move clears, said in its line (*Offsite leaves Beslist on Quiz.*), where it clears one ("One flow per Item", issue 1993). */
  loses?: string | null | undefined;
  /**
   * The Panel the row was dropped from, which moving it takes it off and adding it leaves - or, for a
   * selection carried across a Dashboard switch, the Dashboard it was picked on (issue 1218). Absent where that is not known.
   */
  leaves?: string | undefined;
  itemTitle: string;
  /** The panel it was dropped on, named in both answers so neither is a guess. */
  panelName: string;
  open: boolean;
  onMove: () => void;
  onAdd: () => void;
  onCancel: () => void;
  /** Why the last answer did not happen, if it did not. */
  refusal?: string | null;
  busy?: boolean;
}) {
  return (
    <AlertDialog.Root open={open} onOpenChange={(nowOpen) => !nowOpen && onCancel()}>
      <AlertDialog.Portal>
        <AlertDialog.Overlay className="fixed inset-0 z-floating bg-scrim/30" />
        <AlertDialog.Content
          aria-describedby={undefined}
          className="fixed z-floating left-1/2 top-1/2 w-[min(28rem,calc(100vw-2rem))] -translate-x-1/2 -translate-y-1/2 rounded-lg border border-shade/10 bg-surface p-5 shadow-lg"
        >
          <AlertDialog.Title className="text-base font-semibold">
            {several
              ? `Move these ${several} items to ${panelName}, or add them there as well?`
              : `Move “${itemTitle}” to ${panelName}, or add it there as well?`}
          </AlertDialog.Title>
          <p className="pt-2 text-sm text-ink-soft">
            {addBlocked
              ? several
                ? `Moving them takes each off its panels that follow other stages${leaves ? ` and off the other panels of ${leaves}` : ''}.`
                : `Moving it takes it off ${leaves ?? 'its other panels'}.`
              : several
              ? `Moving them takes each off the other panels of ${leaves ?? 'this dashboard'}; adding them leaves them where they are.`
              : leaves
                ? `Moving it takes it off ${leaves}; adding it leaves it there.`
                : 'Adding it leaves it on the panels it is on now.'}
          </p>
          {loses && <p className="pt-2 text-sm font-medium text-ink">{loses}</p>}

          {refusal && (
            <p role="alert" className="pt-3 text-sm text-over-ink">
              {refusal}
            </p>
          )}

          {/* Cancel first, then the two answers, in the order the delete
              question puts Cancel and Delete: the way out is always in the same
              place, whatever is being asked. */}
          <div className="flex justify-end gap-2 pt-5">
            <AlertDialog.Cancel className="shrink-0 rounded-md border border-shade/10 px-3 py-1.5 text-sm text-ink-soft hover:bg-accent-tint hover:text-accent-deep">
              Cancel
            </AlertDialog.Cancel>
            <button
              type="button"
              disabled={busy || !!addBlocked}
              aria-describedby={addBlocked ? 'add-blocked' : undefined}
              onClick={onAdd}
              className="shrink-0 rounded-md border border-accent px-3 py-1.5 text-sm font-medium text-accent-deep hover:bg-accent-tint disabled:opacity-50"
            >
              {several ? 'Add them here as well' : 'Add it here as well'}
            </button>
            <button
              type="button"
              disabled={busy}
              onClick={onMove}
              className="shrink-0 rounded-md bg-accent px-3 py-1.5 text-sm font-medium text-on-accent hover:bg-accent-hover disabled:opacity-50"
            >
              {several ? 'Move them here' : 'Move it here'}
            </button>
          </div>
          {addBlocked && (
            <p id="add-blocked" className="pt-2 text-right text-sm text-ink-soft">
              {addBlocked}
            </p>
          )}
        </AlertDialog.Content>
      </AlertDialog.Portal>
    </AlertDialog.Root>
  );
}

export default MoveOrAddQuestion;
