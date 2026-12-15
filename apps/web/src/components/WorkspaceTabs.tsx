import { Link, useParams } from '@tanstack/react-router';
import { uuidv7 } from '@cockpit/shared';
import { useSendCommand, whyNotDone as whyNot } from '../api/queries';
import { useWorkspaces } from '../api/useWorkspaces';
import { litForChrome } from '../chrome';
import { useTabDrag } from '../tabDrag';
import { useUndo } from '../undo';
import { Caret, SurfaceMenu, opensOnPress } from './Menu';
import { useWorkspaceActions } from './useWorkspaceActions';

/**
 * The workspaces across the top, and everything that can be done to one
 * ("Change a workspace or a dashboard on the tab it is", issue 267): its name
 * and colour on a form, its place in the strip, and deleting it.
 *
 * **It was a window opened from the header's menu**, and the window was two
 * presses away from a strip you are looking at - so renaming the workspace in
 * front of you meant finding a list of every workspace, finding this one in it,
 * and opening its row's menu. The tab already names the thing and already sits
 * under the pointer; the menu it carries is the whole of what that list was
 * for. What went with the window: the box that made one, which the `+` at the
 * end of the strip had already replaced, and the grip that dragged a row, which
 * is the tab itself now.
 *
 * **The Capture tab has no menu.** It is a screen rather than a workspace
 * (functional definition, "Container hierarchy"), so there is nothing on it to
 * rename, move or delete - and it stays in the shell rather than here.
 *
 * **Every change is shown the moment it is made** ("Show a Workspace rename,
 * colour, delete or reorder the moment you make it", issue 1365): drawn over
 * the list of Workspaces (`drawnAhead.ts`), the form and the question closing at
 * the click. A refusal that arrives later puts the tab back and says why in the
 * undo bar.
 */
export function WorkspaceTabs({
  /** The tab you are on, brought into view by the shell that knows when to. */
  bringIntoView,
}: {
  bringIntoView: (tab: HTMLAnchorElement) => void;
}) {
  const { data } = useWorkspaces();
  const workspaces = data?.workspaces ?? [];
  const params = useParams({ strict: false });
  const send = useSendCommand();
  const offerToUndo = useUndo();

  const order = workspaces.map((w) => w.id);

  /**
   * Moves a workspace, and shows it moved before the server has agreed.
   *
   * **Drawn over the list, put back if it is refused**, which is correctness
   * rather than feel: the order a move is computed from is the order in hand, so
   * a second move made before the first came back would be computed from the
   * list *before* the first and would undo it. The order is drawn where the
   * list is read (`drawnAhead.ts`), which is what makes two moves in a row
   * compose. A refusal puts the tabs back and says why in the undo bar.
   */
  const move = (workspaceId: string, moved: string[]) => {
    send({
      name: 'reorder_workspaces',
      payload: {
        commandId: uuidv7(),
        issuedAt: new Date().toISOString(),
        workspaceId,
        workspaceIds: moved,
      },
    }).catch((failure: unknown) => {
      offerToUndo({ what: `The workspaces were not put in that order. ${whyNot(failure)}` });
    });
  };

  const drag = useTabDrag({ order, onDrop: move });
  const shown = drag.shown.flatMap((id) => workspaces.filter((w) => w.id === id));

  const { entriesFor, dialogs } = useWorkspaceActions(drag.strip);

  return (
    <>
      {/* The strip and its own trailing button share this row's width, at the
          tighter of the two gaps the header uses: the wide `gap-4` between
          the header's own sections left too little of a 480px screen for the
          strip once this button and the header's own split joined it, and a
          single long tab name could no longer be scrolled wholly into view
          ("Give the open workspace and dashboard their own "…", and split
          the header's menu into settings and you", issue 567). */}
      <div className="flex min-w-0 flex-initial items-end gap-1">
        {/* Scrolls within itself rather than widening the page: with enough
            workspaces a plain row pushed a 480px screen to 571px and took the
            whole page sideways with it. The scrollbar is hidden, the way a tab
            strip's is everywhere - drag, trackpad and keyboard focus all still
            move it, and a strip cut off at the edge already says there is more.

            Named, because it is not the only bar of links in this header: the
            dashboards of the workspace you are in sit under it, and two unnamed
            navigations are two identical landmarks to choose between. */}
        <nav
          ref={drag.strip}
          aria-label="Workspaces"
          className="flex min-w-0 flex-initial items-end gap-1 overflow-x-auto [scrollbar-width:none] [&::-webkit-scrollbar]:hidden"
        >
          {shown.map((ws) => {
            const here = ws.id === params.workspaceId;
            return (
              <SurfaceMenu key={ws.id} label={`Actions for ${ws.name}`} heading={ws.name} entries={entriesFor(ws)}>
                <Link
                  ref={here ? bringIntoView : undefined}
                  to="/w/$workspaceId"
                  params={{ workspaceId: ws.id }}
                  onClick={opensOnPress(here)}
                  {...drag.tabProps(ws.id)}
                  className={`${stripTabClass(here)} px-3${
                    drag.inTheAir === ws.id ? ' opacity-60' : ''
                  }`}
                  // Lifted towards white before it is drawn on the chrome
                  // (`chrome.ts`), which is where the reason is.
                  style={{ '--tab-mark': litForChrome(ws.color) } as React.CSSProperties}
                >
                  <span className="mr-1.5 inline-block size-2 rounded-full align-middle bg-[var(--tab-mark)]" />
                  {ws.name}
                  {/* The one you are in opens its menu on a press; the caret says so. */}
                  {here && <Caret />}
                </Link>
              </SurfaceMenu>
            );
          })}
        </nav>
      </div>

      {dialogs}
    </>
  );
}

/**
 * The look every pill in the strip wears - the workspaces, and Capture ahead of
 * them outside a workspace - said once because two in one strip cannot each
 * carry their own copy of what "the one you are on" looks like: the one you are
 * on is a pill filled with the accent's tint, the rest are plain text.
 *
 * Horizontal padding is the caller's, and the only thing that differs between
 * the two: Capture is set a little wider than a workspace.
 */
export function stripTabClass(here: boolean): string {
  return `shrink-0 whitespace-nowrap rounded-full mb-2 py-1 text-sm ${
    here ? 'font-medium text-accent-deep bg-accent-tint' : 'text-ink-soft hover:bg-shade/5 hover:text-ink'
  }`;
}
