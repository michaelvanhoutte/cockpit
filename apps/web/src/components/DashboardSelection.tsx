import { useEffect } from 'react';
import { useSnapshot } from '../api/useSnapshot';
import { focusLastPicked } from '../focusLastPicked';
import { dashboardScope, endSelection, showsABar, useHeldTo, useSelection, useSeveral } from '../selection';
import { SelectionBar } from './SelectionBar';
import { useEditingSeveral } from './useEditingSeveral';
import { useFilingSeveral } from './useFilingSeveral';
import { useAddingAsChild } from './useAddingAsChild';
import { stillOpen } from '@cockpit/shared';

/**
 * What is picked across the Panels of the open Dashboard, and the one bar to act
 * on it ("Select across every panel of a dashboard, with Select all on a panel
 * and on the dashboard", issue 863).
 *
 * **Drawn once by the board rather than by each Panel**, because the selection
 * is the Dashboard's: a bar per Panel could say only how many of its own rows
 * were picked. Moving files every picked Item, from whichever Panel, the way
 * the Inbox's bar files its own (`useFilingSeveral`), and editing a field of
 * every one the same way (`useEditingSeveral`).
 *
 * **It also keeps the selection honest.** It is what holds the Dashboard's
 * scope to the rows its Panels show between them, and what ends it when no view
 * of the Dashboard is on screen any more: the opened whiteboard's column draws
 * it too, so the pick stays across opening and closing a board.
 *
 * **`focusOnArrival`, for the Panels view**: arriving with something picked, from
 * a board that was closed, puts keyboard focus on the last picked Item's row.
 */
export function DashboardSelection({
  workspaceId,
  dashboardId,
  focusOnArrival = false,
}: {
  workspaceId: string;
  dashboardId: string;
  focusOnArrival?: boolean;
}) {
  const scope = dashboardScope(dashboardId);
  const selection = useSelection(scope);
  const several = useSeveral();
  useHeldTo(scope);
  useEffect(() => {
    if (!focusOnArrival) return;
    return focusLastPicked(scope, document.querySelector(`[data-selection-home="${scope}"]`) ?? document);
  }, [focusOnArrival, scope]);
  const { data } = useSnapshot(workspaceId);

  // In the order they were picked, which is the only order the Panels have in
  // common: a Panel's own rows are in front of you, and one Item may be in two.
  // Read through the snapshot rather than through each Panel's rows, and left
  // out once finished, as pruning will in a moment.
  const byId = new Map((data?.items ?? []).filter(stillOpen).map((item) => [item.id, item]));
  const picked = [...selection.picked].flatMap((id) => byId.get(id) ?? []);
  const filingSeveral = useFilingSeveral({
    workspaceId,
    openDashboardId: dashboardId,
    scope,
    picked,
  });
  const addingAsChild = useAddingAsChild(workspaceId, () => endSelection(scope), { panelId: null, heldBy: null, dashboardId });
  const editing = useEditingSeveral({
    workspaceId,
    picked,
    filing: filingSeveral.filing,
    scope,
    onAddAsChildOf: () => addingAsChild.ask(picked, null, true),
    onCombine: (ids) => addingAsChild.combine(ids, null, true),
  });

  return (
    <>
      {showsABar(picked.length, [filingSeveral.refusal, editing.refusal], several, editing.saving !== null) && (
        <SelectionBar
          onBoard
          count={picked.length}
          filing={filingSeveral.filing}
          refusal={[filingSeveral.refusal, editing.refusal].filter(Boolean).join(' ') || null}
          saving={editing.saving}
          editMenu={editing.menu}
          dateField={editing.dateField}
          onMoveTo={filingSeveral.ask}
          onDismiss={editing.askToDismiss}
          onClear={() => endSelection(scope)}
        />
      )}
      {addingAsChild.dialog}
      {filingSeveral.pickers}
      {editing.dismissQuestion}
    </>
  );
}
