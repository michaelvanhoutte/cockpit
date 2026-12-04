import { useEffect, useRef, useState, type ReactNode } from 'react';
import { useQueryClient } from '@tanstack/react-query';
import { REWRITE_OPEN_FOR_MS, rewriteIsUnderWay, uuidv7, whyNotRewritten, type Item, type RewriteHistoryEntry } from '@cockpit/shared';
import { rewriteHistoryForItemQuery, useSendCommand, whyNotDone } from '../api/queries';
import { useUndo } from '../undo';

/**
 * *Rewrite* on an Item's form ("Item form: a description can't be rewritten once words were added at its end…", issue
 * 2160), beside *Split…*. One ask goes to the Worker, which answers at once and has Claude write the description again in
 * the background, so the button reads *Rewriting…* until it lands, also in a form closed and opened again, which reads the
 * row the ask left in what Cockpit changed.
 *
 * **Where a rewrite stands is that row, read from the form's own history** (`useCockpitChanges`): under way while it is
 * pending, and settled as written or as not written with its reason. The tab that asked says how it ended in the bar:
 * Undo for a rewrite that landed, the reason for one that did not. A rewrite that lands while the form is open and was not
 * asked here (another tab, or this form closed and opened again) is put in the box quietly, as the note under the tabs
 * says Cockpit changed the description.
 */
export function useRewriting({
  workspaceId,
  item,
  entries,
  unwritten,
  disabled,
  onWords,
  putBack,
}: {
  workspaceId: string;
  item: Item | undefined;
  /** The Item's history of what Cockpit changed, newest first, once read. */
  entries: readonly RewriteHistoryEntry[] | undefined;
  /** What is typed is not yet written, so it is not what Claude would read. */
  unwritten: boolean;
  /** A save is in flight. */
  disabled: boolean;
  /** The description Claude wrote, for the box to show where nothing was typed over the one it replaced. */
  onWords: (words: string) => void;
  /** Writes the words back as an ordinary edit, for Undo. */
  putBack: (words: string) => Promise<void>;
}): { button: (className: string) => ReactNode; putBackRow: (row: RewriteHistoryEntry) => Promise<void> } {
  const send = useSendCommand();
  const offerToUndo = useUndo();
  const queryClient = useQueryClient();
  /** The row this tab asked for, from the press until it is settled. */
  const [asked, setAsked] = useState<string | null>(null);
  /** Bumped when the time a rewrite is read as under way runs out, so a job lost for good is not read as under way for ever. */
  const [timeUp, setTimeUp] = useState(0);
  /** The rows seen under way here, so one that lands while the form is open is shown even though this tab did not ask. */
  const seenUnderWay = useRef(new Set<string>());
  // Read at each effect: the newest hands, never the render the effect was made in.
  const hands = useRef({ onWords, putBack, offerToUndo });
  hands.current = { onWords, putBack, offerToUndo };

  useEffect(() => {
    if (!entries) return;
    const now = Date.now();
    for (const row of entries) {
      const own = row.id === asked;
      if (rewriteIsUnderWay(row, now)) {
        seenUnderWay.current.add(row.id);
        continue;
      }
      // Pending for longer than a rewrite is read as under way: lost, and the button is offered again.
      if (own && row.status === 'pending') setAsked(null);
      if (row.status === 'pending' || !(own || seenUnderWay.current.has(row.id))) continue;
      seenUnderWay.current.delete(row.id);
      if (row.status === 'rewritten' && row.descriptionAfter !== null) {
        hands.current.onWords(row.descriptionAfter);
        // Undo only in the tab that asked: any other finds the change in the note under the tabs.
        if (own) {
          const before = row.descriptionBefore ?? '';
          hands.current.offerToUndo({ what: 'The description was rewritten', undo: () => hands.current.putBack(before) });
        }
      } else if (own) {
        hands.current.offerToUndo({ what: `The description was ${row.message ?? 'not rewritten'}` });
      }
      if (own) setAsked(null);
    }
  }, [entries, asked, timeUp]);

  // The announcement of a rewrite's end is what reads the row again; this is only for the end of its time.
  useEffect(() => {
    const ends = (entries ?? []).filter((row) => rewriteIsUnderWay(row, Date.now())).map((row) => Date.parse(row.attemptedAt) + REWRITE_OPEN_FOR_MS);
    if (ends.length === 0) return;
    const timer = setTimeout(() => setTimeUp((was) => was + 1), Math.max(Math.min(...ends) - Date.now(), 0) + 50);
    return () => clearTimeout(timer);
  }, [entries, timeUp]);

  const own = entries?.find((row) => row.id === asked);
  // Asked here and not yet read back, or read back and still under way; any row under way, asked in another tab or before the form opened.
  const underWay = (asked !== null && (own === undefined || rewriteIsUnderWay(own, Date.now()))) || (entries?.some((row) => rewriteIsUnderWay(row, Date.now())) ?? false);

  const ask = () => {
    if (!item) return;
    const attemptId = uuidv7();
    // Drawn at the press: *Rewriting…* until the row says how it ended.
    setAsked(attemptId);
    const answer = send({ name: 'ask_for_a_rewrite', payload: { commandId: uuidv7(), issuedAt: new Date().toISOString(), workspaceId, itemId: item.id, attemptId } });
    answer.then(
      (result) => {
        // Nothing opened: refused with its reason, or a rewrite of this Item was under way already and is the one this reads.
        if (result.notRewritten) hands.current.offerToUndo({ what: `The description was not rewritten: ${result.notRewritten}` });
        if (!result.applied) setAsked(null);
        void queryClient.invalidateQueries({ queryKey: rewriteHistoryForItemQuery(item.id).queryKey });
      },
      (failure: unknown) => {
        setAsked(null);
        hands.current.offerToUndo({ what: `The description was not rewritten: ${whyNotDone(failure)}` });
      },
    );
  };

  /**
   * *Put back* on the row of a rewrite that is still the description: the words from before as an ordinary edit, with its own
   * Undo that writes the rewrite again. Said in the bar where the edit was refused, rather than thrown at the row.
   */
  const puttingBack = useRef(false);
  const putBackRow = async (row: RewriteHistoryEntry) => {
    // The row stays until the write is read back, so a second press meanwhile would write twice and say it twice.
    if (puttingBack.current) return;
    puttingBack.current = true;
    try {
      await putBackOnce(row);
    } finally {
      puttingBack.current = false;
    }
  };
  const putBackOnce = async (row: RewriteHistoryEntry) => {
    const before = row.descriptionBefore ?? '';
    const after = row.descriptionAfter ?? '';
    try {
      await hands.current.putBack(before);
    } catch (failure) {
      hands.current.offerToUndo({ what: `The description was not put back: ${failure instanceof Error ? failure.message : whyNotDone(failure)}` });
      return;
    }
    hands.current.offerToUndo({ what: 'The description was put back', undo: () => hands.current.putBack(after) });
  };

  const button = (className: string): ReactNode => {
    if (!item || item.completedAt) return null;
    const why = whyNotRewritten(item);
    const title = unwritten
      ? 'Save your changes first'
      : why !== undefined
        ? why.charAt(0).toUpperCase() + why.slice(1)
        : underWay
          ? 'Claude is rewriting the description'
          : 'Let Claude rewrite the description, keeping everything it says';
    return (
      <button type="button" className={className} disabled={disabled || unwritten || underWay || why !== undefined} title={title} onClick={ask}>
        {underWay ? 'Rewriting…' : 'Rewrite'}
      </button>
    );
  };

  return { button, putBackRow };
}
