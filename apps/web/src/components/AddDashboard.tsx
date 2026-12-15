import { useEffect, useRef, useState } from 'react';
import { useNavigate, useParams } from '@tanstack/react-router';
import { uuidv7 } from '@cockpit/shared';
import { useSendCommand, whyNotDone as whyNot } from '../api/queries';
import { useAllItemsOnScreen } from '../allItemsTab';
import { keepingTheOpenItem } from '../itemForm';
import { useUndo } from '../undo';
import { WHEN_TO_MAKE_ONE } from '../whatThingsAre';
import { NameQuestion } from './NameQuestion';

/**
 * The window that makes a Dashboard, opened from *Add Dashboard…* on the menu of
 * the Workspace you are in (components/WorkspaceTabs.tsx) ("Add and switch
 * dashboards", issue 32).
 *
 * **It was a `+` after the Dashboard tabs.** The header has no `+` any more: the
 * entry sits under the Workspace's name, since the Dashboard it makes is in that
 * Workspace, and a Dashboard's own menu has nothing to make.
 *
 * **Adds at the click**: the tab, the board on it and the switch to it all
 * happen before the server has answered, and no read is asked for first - the
 * route decides whether the dashboard exists against the copy as drawn
 * (`router.tsx`). A refusal takes the tab away, puts you back where you were and
 * says why in the undo bar.
 */
export function NewDashboardQuestion({
  workspaceId,
  open,
  onClose,
  onAdded,
  returnFocusTo,
}: {
  workspaceId: string;
  open: boolean;
  onClose: () => void;
  /** Called when a name was sent, before the question closes; the phone's sheet closes with it, where Cancel returns to the sheet. */
  onAdded?: () => void;
  /** The control the menu was opened from, which the focus goes back to. */
  returnFocusTo: HTMLElement | null;
}) {
  const [name, setName] = useState('');
  const send = useSendCommand();
  const offerToUndo = useUndo();
  const navigate = useNavigate();
  const params = useParams({ strict: false });
  // The place to go back to is only this Workspace's: the phone's sheet can name one that is not on screen.
  const onThisWorkspace = params.workspaceId === workspaceId;
  const openDashboardId = onThisWorkspace ? (params.dashboardId ?? null) : null;
  const allItemsOpen = useAllItemsOnScreen() === workspaceId;
  /**
   * The dashboard on screen as of the latest render, which a refusal that
   * arrives later reads: it puts you back only if you are still on the one that
   * has just gone.
   */
  const onScreen = useRef(openDashboardId);
  useEffect(() => {
    onScreen.current = openDashboardId;
  }, [openDashboardId]);

  /** Closing empties the field, so the next time it opens it asks for a name nobody has typed yet. */
  const close = () => {
    setName('');
    onClose();
  };

  const submit = () => {
    const trimmed = name.trim();
    if (!trimmed) return;
    // The id is made here rather than inside the payload so that the dashboard
    // to switch to is known before the answer comes back.
    const dashboardId = uuidv7();
    const cameFrom = { openDashboardId, allItemsOpen };
    send({
      name: 'add_dashboard',
      payload: {
        commandId: uuidv7(),
        issuedAt: new Date().toISOString(),
        workspaceId,
        dashboardId,
        // The panel it arrives with, made here for the reason the dashboard's
        // own id is.
        panelId: uuidv7(),
        name: trimmed,
      },
    }).catch((failure: unknown) => {
      offerToUndo({ what: `“${trimmed}” was not added. ${whyNot(failure)}` });
      if (onScreen.current === dashboardId) {
        void navigate(
          cameFrom.openDashboardId
            ? {
                to: '/w/$workspaceId/d/$dashboardId',
                params: { workspaceId, dashboardId: cameFrom.openDashboardId },
                search: keepingTheOpenItem,
              }
            : cameFrom.allItemsOpen
              ? { to: '/w/$workspaceId/items', params: { workspaceId }, search: keepingTheOpenItem }
              : { to: '/w/$workspaceId/inbox', params: { workspaceId }, search: keepingTheOpenItem },
        );
      }
    });
    onAdded?.();
    close();
    // You are put on the dashboard you just made: adding one and then having
    // to find it in the bar is two gestures for what reads as one. Counted as
    // on screen from here, so a refusal that settles before the route has
    // landed (one refused offline, before it is sent) still puts you back.
    onScreen.current = dashboardId;
    void navigate({
      to: '/w/$workspaceId/d/$dashboardId',
      params: { workspaceId, dashboardId },
      search: keepingTheOpenItem,
    });
  };

  return (
    <NameQuestion
      open={open}
      question="What is the new dashboard called?"
      explains={WHEN_TO_MAKE_ONE.dashboard}
      showMe="dashboard"
      fieldLabel="Name of the new dashboard"
      placeholder="Project Falcon, Research, Today…"
      submitLabel="Add"
      name={name}
      onNameChange={setName}
      onSubmit={submit}
      onCancel={close}
      returnFocusTo={returnFocusTo}
    />
  );
}
