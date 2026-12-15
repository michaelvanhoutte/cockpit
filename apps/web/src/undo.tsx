import { createContext, useCallback, useContext, useEffect, useRef, useState } from 'react';

/**
 * Putting back what the last change took away ("Undo what just happened",
 * issue 144).
 *
 * **Why it exists.** Dismissing an item is a tombstone, so nothing is
 * destroyed - and nothing in the app could bring it back either, which made an
 * accidental dismissal unrecoverable in practice. Filing has the same problem
 * from the other side: a move sends an item to a dashboard that is not on
 * screen.
 *
 * **The change carries its own inverse.** What is remembered here is a sentence
 * and a function, not an item and a description of what happened to it - so
 * nothing in this file knows what an item, a panel or a status is, and a later
 * gesture - "Drag an item into a panel, and drop it where you want it" (issue
 * 141), "Ask whether to move an item to a panel or add it to one" (issue 142) -
 * adds itself by remembering its own inverse rather than by teaching this file a
 * new case.
 *
 * **Only the last change**, deliberately. A stack is what a document editor
 * needs; what an accident needs is one step back, offered where you are looking
 * and gone shortly after. A second change replaces what is offered, and an undo
 * cannot itself be undone.
 */

/** How long the bar stays before it goes on its own. */
export const THE_BAR_LASTS_MS = 10_000;

export interface Undoable {
  /** What just happened, in one line: "Reply to Bart moved to Falcon". */
  what: string;
  /**
   * Puts it back. Throwing is how it reports that it could not. **Absent where
   * the change cannot be put back** - an undecided Item's move, which decides
   * its Workspace - and the bar then offers only what `show` and `alsoShowOn`
   * give, for as long as it would have offered Undo.
   */
  undo?: () => Promise<unknown>;
  /**
   * Takes the person to what the change made (an Item moved onto a Panel:
   * "Show and Also show on… in the undo bar after moving an Item", issue 849).
   * Pressing it ends the offer, as Undo does.
   */
  show?: () => void;
  /** Opens the picker for putting the same thing on a second Panel; pressing it ends the offer. */
  alsoShowOn?: () => void;
  /**
   * what in two parts, so that a title too long for the bar is the part cut
   * short and the destination after it is always whole: "Look into a che…"
   * moved to Admin & money.
   */
  split?: { title: string; rest: string };
  /**
   * The server's answer to the change being offered back, for a change offered
   * before it has been answered. If it is refused the offer goes, unless a later
   * change has replaced it: there is nothing to put back.
   */
  unlessRefused?: Promise<unknown>;
  /**
   * What the line says once a run of changes has been answered, when that is not
   * what it was offered as: the bar tells what happened, not what was asked for.
   * Offered as if all of them would land; replaced only while this is still the
   * offer on the bar, and left alone when it answers with nothing.
   * `nothingLanded` leaves the line alone, with nothing to put back, show or add
   * to.
   */
  saidAfter?: Promise<{ what: string; split?: { title: string; rest: string }; nothingLanded?: true } | undefined>;
  /**
   * For a line that adds to the last change rather than replacing it: the Item it is about, whose way back the bar keeps, so
   * saying where the next Item of a repeating Item is does not take Undo of the finish that made it ("Recurring items:
   * the next Item can be hidden as later the moment it is made, so it looks lost", issue 2235). Kept only where the
   * line the bar holds names this Item (`“Pay the rent” marked done`), so an unrelated change is never put back under it,
   * and only its Undo: its other buttons go, and the ten seconds start again.
   */
  keepsUndoOf?: string;
}

const Remembering = createContext<((change: Undoable) => void) | null>(null);

/**
 * Offers this change as the one that can be undone, replacing whatever was
 * offered before (but for `keepsUndoOf`, which keeps its Undo).
 *
 * Answers with a function that does nothing outside an `UndoWhatJustHappened`,
 * rather than throwing: a list rendered in a test harness or on a screen with
 * no bar should still work, and losing the offer of an undo is a smaller thing
 * than a screen that will not render.
 */
export function useUndo(): (change: Undoable) => void {
  return useContext(Remembering) ?? noteNothing;
}

const noteNothing = (change: Undoable) => {
  change.unlessRefused?.catch(() => {});
};

const Offering = createContext(false);

/**
 * Whether the bar is offering an undo now. The shortcut tip (`shortcutTip.tsx`)
 * stands aside while it is, since both are drawn in the same place and the way
 * back matters more than a hint.
 */
export function useAnUndoIsOffered(): boolean {
  return useContext(Offering);
}

/**
 * The strip along the bottom of the window that the bar is centred in, shared
 * with the shortcut tip so the two clear the same things. Why each part is
 * there is said where the bar uses it, below.
 */
export const BOTTOM_CENTRE_STRIP =
  'pointer-events-none fixed inset-x-0 bottom-0 z-50 flex justify-center pt-4 pr-[calc(1rem_+_var(--edge-right)_+_var(--docked-form-w,0px))] pb-[calc(1rem_+_var(--edge-bottom)_+_max(var(--selection-bar-h,0px),_var(--phone-bar-h,0px)))] pl-[calc(1rem_+_var(--edge-left))]';

/**
 * The mounted bar's way of emptying itself, so signing out can reach it.
 *
 * A module-level handle rather than another context, because the caller is
 * `session/forget.ts` - which runs outside React, from the one screen that has
 * none of the app mounted. Null when no bar is mounted, which is most of the
 * time on that screen.
 */
let forgetWhenTheVisitEnds: (() => void) | null = null;

/** Empties the bar, if one is mounted. Called when a visit ends. */
export function forgetWhatJustHappened(): void {
  forgetWhenTheVisitEnds?.();
}

/** A button on the bar. */
const BAR_BUTTON =
  'pointer-events-auto shrink-0 rounded px-2 py-1 font-medium text-accent-soft hover:bg-white/10';

/**
 * The bar, and what it is holding. Wraps the shell, so a change made in the
 * Inbox column and one made on a panel are both offered back in the same place.
 */
export function UndoWhatJustHappened({ children }: { children: React.ReactNode }) {
  const [held, setHeld] = useState<Undoable | null>(null);
  /**
   * Which change is on offer, counted rather than compared.
   *
   * An undo is awaited, and anything can happen while it is in flight -
   * including another change being made, which replaces what the bar offers.
   * Without this, the late answer's `forget()` would clear the *new* offer:
   * dismiss one item, press Undo on a slow connection, dismiss another, and the
   * second one's way back disappears the moment the first one lands.
   */
  const offer = useRef(0);
  const [failure, setFailure] = useState<string | null>(null);
  const [undoing, setUndoing] = useState(false);
  /**
   * The timer, kept so a second change restarts it rather than inheriting how
   * long the first had left - ten seconds from the change, every change.
   */
  const goesAt = useRef<ReturnType<typeof setTimeout> | null>(null);

  const forgetNow = useCallback(() => {
    offer.current += 1;
    goesAt.current = null;
    setHeld(null);
    setFailure(null);
    setUndoing(false);
  }, []);

  const forget = useCallback(() => {
    if (goesAt.current) clearTimeout(goesAt.current);
    forgetNow();
  }, [forgetNow]);

  const remember = useCallback(
    (change: Undoable) => {
      if (goesAt.current) clearTimeout(goesAt.current);
      offer.current += 1;
      const mine = offer.current;
      setHeld((was) => (change.keepsUndoOf && !change.undo && was?.undo && was.what.includes(`“${change.keepsUndoOf}”`) ? { ...change, undo: was.undo } : change));
      setFailure(null);
      setUndoing(false);
      goesAt.current = setTimeout(forgetNow, THE_BAR_LASTS_MS);
      change.unlessRefused?.catch(() => {
        if (offer.current === mine) forget();
      });
      change.saidAfter?.then(
        (said) => {
          if (!said || offer.current !== mine) return;
          setHeld((now) => {
            if (now !== change) return now;
            if (said.nothingLanded) return { what: said.what };
            const { split: _was, ...rest } = change;
            return { ...rest, what: said.what, ...(said.split ? { split: said.split } : {}) };
          });
        },
        () => {},
      );
    },
    [forget, forgetNow],
  );

  /**
   * **Signing out takes the bar with it.** It is mounted above the router, so
   * it outlives the navigation to the logon page - and what it is holding is
   * one of the previous person's item titles, on the screen the next person
   * signs in from. `session/forget.ts` empties the three other places this
   * browser holds anything about them; this is the fourth, and it is reached
   * the same way rather than by moving the bar inside a screen.
   */
  useEffect(() => {
    forgetWhenTheVisitEnds = forget;
    return () => {
      if (forgetWhenTheVisitEnds === forget) forgetWhenTheVisitEnds = null;
      if (goesAt.current) clearTimeout(goesAt.current);
    };
  }, [forget]);

  /** Show and Also show on… end the offer and then act, so the bar is not left over what they open. */
  const leaveFor = (go: () => void) => {
    forget();
    go();
  };

  const putItBack = async () => {
    if (!held?.undo || undoing) return;
    // **The clock stops while the undo is in flight.** Without this the bar can
    // reach ten seconds mid-request and unmount, and the failure that arrives a
    // moment later is written to something nothing is drawing - so a slow undo
    // that did not work looks exactly like one that did.
    if (goesAt.current) clearTimeout(goesAt.current);
    goesAt.current = null;
    setUndoing(true);
    setFailure(null);
    // Which offer this answer belongs to. Anything that lands after another
    // change has been made says nothing about the bar any more.
    const answering = offer.current;
    try {
      await held.undo();
      if (offer.current !== answering) return;
      forget();
    } catch (error) {
      if (offer.current !== answering) return;
      // Said, and given its own full time to be read. Not retried and not
      // cleared: what the server has is what the item is, and offering the same
      // undo again would be offering to guess a second time.
      setFailure(error instanceof Error ? error.message : 'that could not be put back');
      setUndoing(false);
      goesAt.current = setTimeout(forgetNow, THE_BAR_LASTS_MS);
    }
  };

  return (
    <Remembering.Provider value={remember}>
      <Offering.Provider value={held !== null}>{children}</Offering.Provider>
      {held && (
        <div
          // `status` rather than `alert`: it reports something that has already
          // happened and is not an error, so it is announced without
          // interrupting what is being read.
          role="status"
          // Laid over the window rather than in the page, so nothing above it
          // moves it off the home indicator: its own padding is what keeps the
          // way back reachable (styles.css, `--edge-bottom`). A docked item
          // form sets `--docked-form-w` while open, so the bar is centred in
          // the page beside it rather than across the form's footer.
          //
          // **`pointer-events-auto` against the page's own lock.** Radix's
          // modal primitives - `Dialog`, and `DropdownMenu` the same way -
          // set `pointer-events: none` on `<body>` while one is open, which
          // every descendant inherits - this bar included, since it is
          // mounted above the router rather than inside whichever one is on
          // screen ("Say a flagged pair is not a duplicate", issue 408, first
          // found an offer could be made from inside a `Dialog`). Without
          // this, the bar is visible and its text is read, but the Undo
          // button under a click does nothing at all - not refused, just
          // inert.
          //
          // **On the bar, not on the strip it is centred in**, which spans the
          // whole bottom of the window: a strip that took presses would
          // swallow every one on whatever sits under it for as long as an
          // offer lasted.
          //
          // **And the selection bar pinned to the screen**,
          // `--selection-bar-h` (`SelectionBar.tsx`), where the Inbox has no
          // room beside the dashboards: it holds the same edge, and an offer
          // drawn over it covers **Move to…**. A Dashboard's bar publishes
          // where it stands on the board, so the offer clears it there too.
          // Unset, so zero, for the Inbox's, which stays in its own column.
          //
          // **Hidden while Edit ▾ is open** (`EditSeveralMenu.tsx`): it is
          // drawn above menus, so it would cover their lowest entries.
          className={`${BOTTOM_CENTRE_STRIP} [:root[data-editing-several]_&]:invisible`}
        >
          <div className="pointer-events-auto flex max-w-[min(32rem,calc(100vw-2rem))] flex-wrap items-center gap-x-3 gap-y-1 rounded-lg bg-toast px-4 py-2.5 text-sm text-white shadow-lg">
            {held.split && !failure ? (
              <span className="flex min-w-[min(14rem,100%)] flex-1" title={held.what}>
                <span className="min-w-0 truncate">{held.split.title}</span>
                <span className="shrink-0 whitespace-pre">{held.split.rest}</span>
              </span>
            ) : (
              <span className="min-w-[min(14rem,100%)] flex-1 truncate">{failure ?? held.what}</span>
            )}
            <div className="ml-auto flex shrink-0 items-center">
              {!failure && held.show && (
                <button type="button" disabled={undoing} onClick={() => leaveFor(held.show!)} className={BAR_BUTTON + ' disabled:opacity-50'}>
                  Show
                </button>
              )}
              {!failure && held.alsoShowOn && (
                <button type="button" disabled={undoing} onClick={() => leaveFor(held.alsoShowOn!)} className={BAR_BUTTON + ' disabled:opacity-50'}>
                  Also show on…
                </button>
              )}
              {held.undo && (
                <button
                  type="button"
                  disabled={undoing}
                  onClick={() => void putItBack()}
                  // `pointer-events-auto` again, rather than relying on it
                  // inheriting from the bar's own container above: this is the
                  // element a click actually has to land on.
                  className={BAR_BUTTON + ' disabled:opacity-50'}
                >
                  Undo
                </button>
              )}
            </div>
          </div>
        </div>
      )}
    </Remembering.Provider>
  );
}
