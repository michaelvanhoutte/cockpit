import { useEffect, useRef, useState } from 'react';
import { useNavigate } from '@tanstack/react-router';
import { uuidv7 } from '@cockpit/shared';
import { useSendCommand, whyNotDone as whyNot } from '../api/queries';
import { useUndo } from '../undo';
import { WHEN_TO_MAKE_ONE } from '../whatThingsAre';
import { NameQuestion } from './NameQuestion';

/**
 * Adds a Workspace at the click and opens it before the server has answered
 * ("Open a new Workspace the moment you add it", issue 1366): the tab, its
 * first Dashboard and that Dashboard's Panel are drawn from what the tab made,
 * no read of it is asked for first, and the route decides whether it exists
 * against the list as drawn (`router.tsx`). **A refusal takes it away, puts you
 * back where you were and says why in the undo bar**; `openWorkspaceId` is the
 * Workspace you are on, none from the first-Workspace page.
 *
 * Shared by *New Workspace…* and by the first-Workspace page, which is why it is
 * a hook: the two differ in what asks for the name, not in what happens next.
 */
export function useAddWorkspace(openWorkspaceId: string | null): (name: string) => void {
  const send = useSendCommand();
  const offerToUndo = useUndo();
  const navigate = useNavigate();
  /**
   * The Workspace on screen as of the latest render, which a refusal that
   * arrives later reads: it puts you back only if you are still on the one that
   * has just gone.
   */
  const onScreen = useRef(openWorkspaceId);
  useEffect(() => {
    onScreen.current = openWorkspaceId;
  }, [openWorkspaceId]);

  return (name) => {
    // Made here rather than inside the payload, so the Workspace to open is
    // known before the answer comes back.
    const workspaceId = uuidv7();
    send({
      name: 'create_workspace',
      payload: {
        commandId: uuidv7(),
        issuedAt: new Date().toISOString(),
        workspaceId,
        // The Panel its first Dashboard arrives with.
        panelId: uuidv7(),
        name,
      },
    }).catch((failure: unknown) => {
      offerToUndo({ what: `“${name}” was not added. ${whyNot(failure)}` });
      if (onScreen.current === workspaceId) {
        void navigate(
          openWorkspaceId ? { to: '/w/$workspaceId', params: { workspaceId: openWorkspaceId } } : { to: '/' },
        );
      }
    });
    // Counted as on screen from here, so a refusal that settles before the
    // route has landed (one refused offline, before it is sent) still puts you back.
    onScreen.current = workspaceId;
    void navigate({ to: '/w/$workspaceId', params: { workspaceId } });
  };
}

/**
 * The window that makes a Workspace, opened from *New Workspace…* on a Workspace's menu
 * (components/WorkspaceTabs.tsx).
 *
 * **Adding a workspace was reachable only through the header's menu**, two
 * presses in, on the deliberate grounds that you make three or four workspaces
 * in a lifetime and a control for that does not earn a place on the chrome. It
 * then had a `+` at the end of the tabs; the header has no `+` any more, and the
 * entry sits below the divider of a Workspace's menu, apart from what that menu
 * does to the one it names. The same dialog says *what a workspace is*, so the
 * explanation is one press from the tab you are on.
 */
export function NewWorkspaceQuestion({
  openWorkspaceId,
  open,
  onClose,
  returnFocusTo,
}: {
  openWorkspaceId: string | null;
  open: boolean;
  onClose: () => void;
  /** The control the menu was opened from, which the focus goes back to. */
  returnFocusTo: HTMLElement | null;
}) {
  const [name, setName] = useState('');
  const add = useAddWorkspace(openWorkspaceId);

  /** Closing empties the field, so the next time it opens it asks for a name nobody has typed yet. */
  const close = () => {
    setName('');
    onClose();
  };
  const submit = () => {
    const trimmed = name.trim();
    if (!trimmed) return;
    add(trimmed);
    // Closed at the click: whatever the server says arrives in the undo bar.
    close();
  };

  return (
    <NameQuestion
      open={open}
      question="What is the new workspace called?"
      explains={WHEN_TO_MAKE_ONE.workspace}
      showMe="workspace"
      fieldLabel="Name of the new workspace"
      placeholder="Work, Personal, a customer…"
      submitLabel="Add"
      name={name}
      onNameChange={setName}
      onSubmit={submit}
      onCancel={close}
      returnFocusTo={returnFocusTo}
    />
  );
}
