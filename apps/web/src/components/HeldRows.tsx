import { useMemo } from 'react';
import { childrenOf, dayOf, isLater, itemLabel, panelIsDueBoard, panelTakesItems, type Item } from '@cockpit/shared';
import { useLatestSnapshot, useSendCommand } from '../api/queries';
import { fetchedChunk } from '../filing';
import { useSnapshot } from '../api/useSnapshot';
import { useUndo } from '../undo';
import { useUnfolded } from '../unfoldedParents';
import { useLaterShown } from '../laterItems';
import { ItemList } from './ItemList';
// What these send is drawn ahead by it (`ChildrenDrawn`, drawnAhead.ts).
import '../childrenDrawnAhead';

/**
 * A parent's children as full rows of their own, indented under its row
 * while it is unfolded ("Brainstorming: an Item can't hold other Items", issue
 * 1825): the POC's child rows, each with its status, menu and drag. Only the
 * open ones the Workspace's read holds; the parent's row counts the rest.
 */
export default function HeldRows({
  workspaceId,
  parent,
  panelId,
  openDashboardId,
  hidden,
  sorted,
  inside,
}: {
  workspaceId: string;
  parent: Item;
  panelId: string | null;
  openDashboardId: string | null;
  /** That the list it is under is off screen, a collapsed Panel's, so these rows are too. */
  hidden: boolean;
  /** That the Panel sorts its rows, which the children follow: they take no reorder (issue 1858). */
  sorted: boolean;
  /** The Item holding the parent, where its row is drawn inside one rather than on a Panel or in the Inbox. */
  inside?: Item | undefined;
}) {
  const { unfolded } = useUnfolded(parent.id);
  const { data } = useSnapshot(workspaceId);
  const laterShownOn = useLaterShown();
  // Under a Panel of Items that sets later Items aside, a child due that far out is too (issue 1873).
  // A board by due date sets none aside: Later is where they are.
  const underPanel = panelId === null ? undefined : data?.panels.find((panel) => panel.id === panelId);
  const setsLaterAside =
    panelId !== null && !laterShownOn(panelId) && panelTakesItems(underPanel ?? { kind: 'filter' }) && !(underPanel && panelIsDueBoard(underPanel));
  const today = dayOf(new Date());
  const held = useMemo(
    () =>
      childrenOf(data?.children ?? [], data?.items ?? [], parent.id).filter(
        (child) => !setsLaterAside || !isLater(child.dueDate, today),
      ),
    [data?.children, data?.items, parent.id, setsLaterAside, today],
  );
  const send = useSendCommand();
  const offerToUndo = useUndo();
  const latest = useLatestSnapshot();
  /** Makes a child a row again right under this parent, in the list the parent is drawn in, with Undo putting it back in. */
  const takeOut = (item: Item) =>
    void fetchedChunk(() => import('../draggingOut'))
      .then((loaded) => loaded.takenOutBeside({ workspaceId, send, offerToUndo, latest }, { parent, grandparent: inside, panelId, snapshot: data }, item))
      // A chunk that did not load is said as a refusal is, in the undo bar.
      .catch((error: unknown) =>
        offerToUndo({ what: `“${itemLabel(item)}” was not taken out of ${itemLabel(parent)}.${error instanceof Error ? ` ${error.message}` : ''}` }),
      );
  if (!unfolded || held.length === 0) return null;
  return (
    // In columns the parent's own cell holds them (`rowFor` in `ItemList`), so they sit in its column.
    <li className="border-l-2 border-accent/25 pl-5" data-child-rows={parent.id}>
      <ItemList
        workspaceId={workspaceId}
        items={held}
        openDashboardId={openDashboardId}
        panelId={panelId}
        gathered
        heldBy={parent}
        onTakeOut={takeOut}
        takenOutInto={inside}
        hidden={hidden}
        sorted={sorted}
        emptyMessage=""
      />
    </li>
  );
}

/**
 * A row's ▸ when it holds Items: folds and unfolds them under it, and does
 * nothing else - no open, no pick - so a press stops here.
 */
export function Unfolder({ itemId, label }: { itemId: string; label: string }) {
  const { unfolded, toggle } = useUnfolded(itemId);
  const stopHere = (event: React.SyntheticEvent) => event.stopPropagation();
  return (
    <button
      type="button"
      aria-expanded={unfolded}
      aria-label={unfolded ? `Fold ${label}` : `Unfold ${label}`}
      data-unfolds={itemId}
      onPointerDown={stopHere}
      onMouseDown={stopHere}
      onPointerUp={stopHere}
      onDoubleClick={stopHere}
      onClick={(event) => {
        event.stopPropagation();
        event.preventDefault();
        toggle();
      }}
      className="w-3 shrink-0 text-xs text-accent-deep"
    >
      {unfolded ? '▾' : '▸'}
    </button>
  );
}
