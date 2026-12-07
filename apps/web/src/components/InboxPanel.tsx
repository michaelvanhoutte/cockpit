import { Suspense, lazy, useEffect, useRef, useState } from 'react';
import { useSnapshot } from '../api/useSnapshot';
import { ItemList } from './ItemList';
import { RowMenu } from './Menu';
import { ITEM_BEING_DRAGGED } from '../dropAt';
import { INBOX_KEY } from '../inboxCollapsed';
import { extendingSelection, inboxStep } from '../inboxKeys';
import { inboxScope, pickAlone } from '../selection';
import { useDockedItem } from '../itemForm';
import { useRoomForTheInbox } from '../roomForTheInbox';
import { rowOf, useLanding, useLandingStep } from '../landOnItem';
import { restedLongEnough } from '../switchWhileDragging';
import { filingsThatFile, itemsInTheInbox } from '@cockpit/shared';
import { useFirstFiled } from '../firstFiled';

// Out of the initial bundle, and mounted only once asked for - the same way
// a row mounts its own - since nothing on first paint needs it.
const SmartRefinementsWindow = lazy(() => import('./SmartRefinementsWindow'));

// The ↻ and its note, fetched once the Workspace lists a connection to check ("Inbox: mail you just labelled waits for the five-minute check, or a Check now per connection in Settings: add a ↻ to the Inbox heading that checks them all now", issue 1835).
const CheckConnections = lazy(() => import('./CheckConnections'));

// What an empty Inbox says, and the connect line at the foot of one that is not: fetched only when drawn (issue 2239).
const InboxEmpty = lazy(() => import('./InboxEmpty'));
const ConnectLine = lazy(() => import('./InboxEmpty').then((module) => ({ default: module.ConnectLine })));

/** The connections to check where the read lists none, held once so a render does not make a new list. */
const NONE_TO_CHECK: readonly { sourceAccountId: string; name: string }[] = [];

/** How many items the Inbox holds, or null until the snapshot has arrived. */
function useInboxCount(workspaceId: string): number | null {
  const { data } = useSnapshot(workspaceId);
  return data
    ? itemsInTheInbox(data.items, filingsThatFile(data.filings, data.panels), data.children).length
    : null;
}

/**
 * The collapsed Inbox: a chip in the leftmost slot of the Dashboard bar with its
 * name, its count and the way back ("Collapse the Inbox to its heading, and open
 * it again with one press", issue 535).
 *
 * **A row held on it opens the Inbox, and it is never a place to land** - the
 * same gesture that switches dashboards on a tab (`DashboardBar.tsx`): a rest of
 * the full dwell opens the column and the drag carries on into its list, and a
 * row let go on the chip does nothing rather than being followed as a link.
 * `className` is the bar's own tab look, so the bar is the height it is with the
 * column open.
 */
export function InboxChip({
  workspaceId,
  onOpen,
  className,
}: {
  workspaceId: string;
  onOpen: () => void;
  className: string;
}) {
  const count = useInboxCount(workspaceId);
  /** Since when a row has rested here; a ref, for the reason the tabs' is. */
  const restingSince = useRef<number | null>(null);
  return (
    <button
      type="button"
      className={className}
      title={`Open the Inbox (${INBOX_KEY.toUpperCase()})`}
      data-shortcut-tip="inbox"
      onClick={onOpen}
      onDragOver={(event) => {
        if (!event.dataTransfer.types.includes(ITEM_BEING_DRAGGED)) return;
        event.preventDefault();
        const now = Date.now();
        if (restingSince.current === null) {
          restingSince.current = now;
          return;
        }
        if (!restedLongEnough(restingSince.current, now)) return;
        restingSince.current = null;
        onOpen();
      }}
      onDragLeave={() => {
        restingSince.current = null;
      }}
      onDrop={(event) => {
        if (event.dataTransfer.types.includes(ITEM_BEING_DRAGGED)) event.preventDefault();
        restingSince.current = null;
      }}
    >
      <span className="flex min-h-9 items-center gap-1.5">
        <span className="text-xs font-semibold uppercase tracking-[0.11em]">Inbox</span>
        {count !== null && <span className="text-xs tabular-nums">{count}</span>}
        <span aria-hidden="true">»</span>
      </span>
    </button>
  );
}

/**
 * The Inbox's name and how much is in it, drawn wherever the Inbox is headed:
 * in the dashboard band above the column, where there is room for a column
 * (pages/Layout.tsx), and on the screen the tab opens where there is not
 * (pages/WorkspacePage.tsx).
 *
 * **Separate from the panel below it** because on a wide screen the two are not
 * in the same place: the heading sits on the band beside the dashboard tabs and
 * the list sits on the sheet under it, which is what says the Inbox is the
 * workspace's rather than one of its dashboards ("Cockpit Shell Explorations",
 * artboard 2c).
 *
 * It costs no request of its own: the count is the same view over the same
 * snapshot the column below is already reading.
 */
export function InboxHeading({
  workspaceId,
  id,
  onCollapse,
}: {
  workspaceId: string;
  id?: string;
  /** Where the column can be collapsed: given only beside the dashboards, not on the phone's screen of its own. */
  onCollapse?: () => void;
}) {
  const count = useInboxCount(workspaceId);
  const { data: held } = useSnapshot(workspaceId);
  // Drawn only where the Workspace's read lists a connection to check, so a guest and a Workspace with none see no ↻.
  const checkable = held?.checkable ?? NONE_TO_CHECK;
  /** Where the ↻'s note is drawn, under the heading. */
  const [noteSlot, setNoteSlot] = useState<HTMLElement | null>(null);

  /** What Cockpit changed across the Inbox, opened from this heading's own menu ("Show what Cockpit changed on the item itself", issue 690). */
  const [historyOpen, setHistoryOpen] = useState(false);
  const opener = useRef<HTMLElement | null>(null);

  return (
    <>
      <div className="flex items-baseline gap-2">
        {onCollapse && (
          <button
            type="button"
            onClick={onCollapse}
            title={`Collapse the Inbox (${INBOX_KEY.toUpperCase()})`}
            aria-label="Collapse the Inbox"
            data-shortcut-tip="inbox"
            className="-ml-1 rounded px-1 text-xs text-ink-faint hover:text-ink"
          >
            «
          </button>
        )}
        <h2
          id={id}
          className="text-xs font-semibold uppercase tracking-[0.11em] text-accent-deep"
        >
          Inbox
        </h2>
        <div className="ml-auto flex items-center gap-0.5">
          {/* Nothing where the snapshot has not arrived, rather than a zero: an
              Inbox that has not been read yet is not an empty one. */}
          {count !== null && (
            <span className="text-xs tabular-nums text-ink-faint">{count}</span>
          )}
          {checkable.length > 0 && (
            <Suspense fallback={null}>
              <CheckConnections workspaceId={workspaceId} checkable={checkable} noteSlot={noteSlot} />
            </Suspense>
          )}
          <RowMenu
            label="Actions for the Inbox"
            entries={[
              {
                label: 'Suggestions…',
                onSelect: (openedFrom) => {
                  opener.current = openedFrom;
                  setHistoryOpen(true);
                },
              },
            ]}
          />
        </div>
      </div>
      {/*
        Zero tall: the note is drawn over the column under the heading, so the band the heading sits in never changes height.
        Always there and polite, so a screen reader announces the note's first words; not a `status` role, which the
        undo bar is, so the page keeps one status to find.
      */}
      <div ref={setNoteSlot} aria-live="polite" className="relative" />
      {historyOpen && (
        <Suspense fallback={null}>
          <SmartRefinementsWindow
            open={historyOpen}
            onClose={() => setHistoryOpen(false)}
            returnFocusTo={opener.current}
            workspaceId={workspaceId}
          />
        </Suspense>
      )}
    </>
  );
}

/**
 * One workspace's Inbox, holding every item still to deal with. Which items that is, is a view over the snapshot evaluated in
 * the client (architecture, "The read model: persisted snapshot, revalidate,
 * push"): the wire carries the workspace's open items and nothing about how
 * they are grouped.
 *
 * **It is rendered in two places and is the same Inbox in both** ("Show the
 * Inbox beside the dashboards instead of as a tab", issue 117): a column down
 * the left of the shell where there is room for one, and a screen of its own
 * where there is not. Nothing here knows which - what changes is the width it
 * is given.
 *
 * **What is in it is what is filed nowhere** ("Panels hold the items filed into
 * them, and the Inbox holds the rest", issue 36): every item still to deal with
 * that no panel holds. That is what makes filing an item the thing that takes
 * it out of the Inbox, rather than a status change nobody made.
 */
export function InboxPanel({ workspaceId }: { workspaceId: string }) {
  const { data, isLoading, error } = useSnapshot(workspaceId);

  // Find's landing on an Item of the Inbox ("Find an open Item with F and
  // Shift+F, and land on its row", issue 828); the shell has opened the column.
  const landing = useLanding();
  const box = useRef<HTMLDivElement>(null);
  const stepLanding = useLandingStep();
  const dock = useDockedItem();
  const room = useRoomForTheInbox();
  const showFiled = useFirstFiled(workspaceId);
  useEffect(() => {
    if (!landing || landing.place.kind !== 'inbox') return;
    return stepLanding(landing, rowOf(box.current, landing.itemId));
  });

  /**
   * **The column never says the workspace could not be read**, however badly
   * it went. The shell says it once for the whole window (pages/Layout.tsx)
   * where there is a read held to keep drawing behind it, and the screen
   * beside this column says it where there is not - and the Inbox adding a
   * second voice is what put the same notice on screen twice, in two different
   * widths, for one failed read.
   */
  if (error && !data) return null;
  if (isLoading || !data) {
    return <p className="px-4 py-3 text-ink-faint">Loading…</p>;
  }

  // Everything still yours to handle that is on no panel.
  // A filing onto a Filter is no filing at all (`filingsThatFile`), so the item
  // it names is still here - which is the whole of what makes one harmless.
  const filed = filingsThatFile(data.filings, data.panels);
  // Held by an Item is out of it too ("Brainstorming: an Item can't hold other Items", issue 1825), as filed on a Panel is.
  const inbox = itemsInTheInbox(data.items, filed, data.children);

  /* No box of its own and no heading: the column it is drawn in is the hollow
     in the sheet (pages/Layout.tsx), and the name and count are up in the band
     above it. What is left here is what the Inbox actually holds. */
  return (
    // At least as tall as the column it is drawn in, so the list takes what the
    // form above it leaves: as tall as the whole column, it overflowed by the
    // form's own height and always scrolled.
    <div
      ref={box}
      className="flex min-h-full flex-col"
      // What a form docked from the Inbox returns the keyboard to on Escape
      // (`ItemForm.tsx`), found by this mark rather than by an id.
      data-inbox=""
      // J and K, ↓ and ↑ move the focus a row at a time, and the docked form
      // follows it ("Move through the Inbox with J and K, the docked form
      // following", issue 1110). Only at a desk, only while the keyboard is
      // on a row: `inboxStep` leaves a field, a menu and a window their keys,
      // and a portal-drawn menu entry reaches here through the React tree
      // without being inside the column in the DOM.
      onKeyDown={(event) => {
        const target = event.target;
        if (!room || !(target instanceof HTMLElement) || !event.currentTarget.contains(target)) return;
        // Z presses the undo bar's Undo, whichever row the keyboard is on.
        if (/^z$/i.test(event.key)) {
          const press = event.nativeEvent;
          const show = dock.show;
          void import('../inboxTriage').then((follow) => follow.undoAndFocus(press, show));
        }
        const step = inboxStep(event.nativeEvent);
        const from = step === null ? null : target.closest('li[data-item-row]');
        if (step === null || !from) return;
        event.preventDefault();
        const rows = [...event.currentTarget.querySelectorAll<HTMLElement>('li[data-item-row]')];
        const to = rows[rows.indexOf(from as HTMLElement) + step];
        if (!to) return;
        to.focus();
        // Shift extends the selection to the row reached; a plain step picks that
        // row alone, the focus and the pick being one ("Accept the proposals of a
        // selection with Enter", issue 1112; "Pick a row with a plain click, and
        // keep a single pick's own actions", issue 1236).
        const scope = inboxScope(workspaceId);
        if (event.shiftKey) {
          const ids = rows.map((row) => row.dataset.itemId!);
          const [fromId, toId] = [(from as HTMLElement).dataset.itemId!, to.dataset.itemId!];
          extendingSelection(() => import('../inboxTriage').then((follow) => follow.extendSelection(scope, ids, fromId, toId)));
        } else pickAlone(scope, to.dataset.itemId!);
        // Followed where a form is docked open, and opened docked where none
        // is, for this opening only (`ItemForm.tsx`): a centered window would
        // take the keys it was moved for, and the account's own choice is
        // left as it is.
        dock.show(to.dataset.itemId!, { keepFocus: true });
      }}
    >
      <ItemList
        workspaceId={workspaceId}
        items={inbox}
        // The Inbox is beside the dashboards rather than one of them, so
        // there is no dashboard here for the picker to offer first.
        openDashboardId={null}
        // An empty Inbox says what lands here and how to fill it, every time; right after a new account's first filing it says Filed (issue 2239).
        emptyMessage={
          <Suspense fallback={null}>
            <InboxEmpty workspaceId={workspaceId} filed={showFiled} />
          </Suspense>
        }
        fillsTheRestOfItsColumn
        groupByProposal
      />
      {inbox.length > 0 && (
        <Suspense fallback={null}>
          <ConnectLine workspaceId={workspaceId} />
        </Suspense>
      )}
    </div>
  );
}
