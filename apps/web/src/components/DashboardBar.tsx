import { useEffect, useRef, useState } from 'react';
import { Link, useNavigate } from '@tanstack/react-router';
import {
  isPhoneWidth,
  uuidv7,
  type Dashboard,
  type PanelKind,
  NO_DASHBOARD_FILTER,
  isFiltering,
  drawnRows,
} from '@cockpit/shared';
import { dashboardScope, pickAll, shownOn } from '../selection';
import { filtersUsingDashboard, joinedBy } from '../filters';
import { useSendCommand, whyNotDone as whyNot } from '../api/queries';
import { useSnapshot } from '../api/useSnapshot';
import { lossesOf, onDashboard, stageLossLine } from '../stageLoss';
import { useDashboardFilter, useFilterBarOpen, useFilteredDashboardIds } from '../dashboardFilter';
import { usePanelsCollapsed } from '../panelsCollapsed';
import { useScreenWidth } from '../panels/useScreenWidth';
import { allItemsFilterId, setAllItemsTab, useAllItemsTab } from '../allItemsTab';
import { ITEM_BEING_DRAGGED } from '../dropAt';
import { carryAcrossSwitch } from '../itemInTheAir';
import { browserStore } from '../lastVisited';
import { useRoomForTheInbox } from '../roomForTheInbox';
import { keepingTheOpenItem } from '../itemForm';
import { useTabDrag } from '../tabDrag';
import { useUndo } from '../undo';
import { PanelKindPicture } from './PanelKindPicture';
import { dashboardToSwitchTo } from '../switchWhileDragging';
import { FunnelGlyph } from './DashboardFilterBar';
import { DeleteQuestion } from './DeleteQuestion';
import { Caret, SurfaceMenu, opensOnPress, type MenuEntry } from './Menu';
import { NameQuestion } from './NameQuestion';
import { RowForm } from './RowForm';
import {
  WHAT_A_PANEL_HOLDS,
  WHEN_TO_MAKE_ONE,
  WHAT_A_SECTION_IS,
} from '../whatThingsAre';
import { rowsToSave, withSectionAdded } from '../panels/arrangement';
import { boardRowsOf } from '../panels/boardRows';

/**
 * The bar under the workspace tabs: the workspace's dashboards, a `+` that adds
 * one ("Add and switch dashboards", issue 32), and - on a screen too narrow for
 * the Inbox to sit beside them - the Inbox pinned at the left.
 *
 * **The Inbox is never a dashboard**, wherever it appears. It is always there,
 * it cannot be renamed, deleted or moved, and it is not a row of the dashboards
 * table at all - so nothing can address it to change it.
 *
 * **A dashboard is moved by dragging its tab along the bar** ("Reorder a
 * workspace's dashboards by dragging their tabs", issue 503), the gesture the
 * workspace tabs above take, through the same `useTabDrag`.
 *
 * The dashboards come from the workspace's snapshot, which the page below is
 * reading anyway (architecture, "The read model: persisted snapshot,
 * revalidate, push"), so switching workspace changes this bar without a second
 * call of its own to keep in step.
 */
export function DashboardBar({
  workspaceId,
  openDashboardId = null,
  allItemsOpen = false,
}: {
  workspaceId: string;
  /**
   * The dashboard being looked at, so resting a drag on its own tab is not a
   * switch ("Scroll while dragging, and switch dashboards by resting on one",
   * issue 143).
   */
  openDashboardId?: string | null;
  /**
   * That *All items* is the page on screen, so its tab is the one marked and
   * its own "…" is drawn. No dashboard is open then.
   */
  allItemsOpen?: boolean;
}) {
  const { data } = useSnapshot(workspaceId);
  const dashboards = data?.dashboards ?? [];
  const allItemsOn = useAllItemsTab(workspaceId);
  const roomForTheInbox = useRoomForTheInbox();
  const navigate = useNavigate();
  const filteredIds = useFilteredDashboardIds(
    browserStore(),
    dashboards.map((d) => d.id),
  );
  const [filterBarOpen, setFilterBarOpen] = useFilterBarOpen(openDashboardId);
  const [openFilter, setOpenFilter] = useDashboardFilter(browserStore(), openDashboardId);
  // All items has a filter of its own, kept under an id no dashboard can have.
  const [allItemsFilter, setAllItemsFilter] = useDashboardFilter(browserStore(), allItemsFilterId(workspaceId));
  const [allItemsBarOpen, setAllItemsBarOpen] = useFilterBarOpen(allItemsFilterId(workspaceId));
  const allItemsFiltered = isFiltering(allItemsFilter);
  // Read off the filter itself rather than the list of tabs, which waits on the
  // snapshot: the controls below are locked from the first paint.
  const openIsFiltered = isFiltering(openFilter);

  const send = useSendCommand();
  const offerToUndo = useUndo();
  /**
   * The dashboard whose form is open and the name typed into it, and the one
   * whose delete is waiting to be confirmed. Nothing is sent until Save or
   * Delete, so both are drafts.
   */
  const [editing, setEditing] = useState<{ id: string; name: string } | null>(null);
  const [deleting, setDeleting] = useState<string | null>(null);
  /**
   * The tab the form or the question was opened from, so the focus can go back
   * to it. A ref rather than state: nothing on screen depends on it, and it is
   * read only as the thing it opened closes.
   */
  const askedFrom = useRef<HTMLElement | null>(null);
  /**
   * The dashboard just deleted, while the focus is still owed to the bar. Null
   * once it has been given somewhere. Which one it was is the whole of what
   * this has to remember: the tab is still drawn for as long as the snapshot in
   * hand holds it, so "is there a tab to focus" would put the focus on the one
   * about to be taken away.
   */
  const focusOwedAfterDeleting = useRef<string | null>(null);

  const order = dashboards.map((d) => d.id);

  /**
   * Moves a dashboard along the bar, shown moved at once: the change is drawn
   * over the server's copy (`drawnAhead.ts`), so the bar the next move is
   * computed from is the bar as it stands, and a second move made before the
   * first is answered builds on it rather than undoing it. A refusal puts the
   * tabs back and says why in the undo bar.
   */
  const move = (dashboardId: string, moved: string[]) => {
    send({
      name: 'reorder_dashboards',
      payload: {
        commandId: uuidv7(),
        issuedAt: new Date().toISOString(),
        workspaceId,
        dashboardId,
        dashboardIds: moved,
      },
    }).catch((failure: unknown) => {
      offerToUndo({ what: `The dashboards were not put in that order. ${whyNot(failure)}` });
    });
  };

  const drag = useTabDrag({ order, onDrop: move });
  const shown = drag.shown.flatMap((id) => dashboards.filter((d) => d.id === id));

  /**
   * Which dashboard's name a drag is resting on, and since when.
   *
   * A ref: nothing on screen depends on it, and it changes on every `dragover`
   * - which fires several times a second - so holding it in state would redraw
   * the whole bar under a drag for nothing.
   */
  const restingOn = useRef<{ dashboardId: string; since: number } | null>(null);

  /**
   * A drag held over a dashboard's name switches to it, so a row can be
   * dropped on a panel that is not on the screen it started from ("Scroll while
   * dragging, and switch dashboards by resting on one", issue 143).
   *
   * **Decided on the drag events themselves rather than on a timer**, because
   * `dragover` keeps firing while a drag is held still - which is exactly the
   * gesture this is about - so a timer would be a second clock saying the same
   * thing.
   */
  const restOn = (event: React.DragEvent, dashboardId: string) => {
    // Only a row of ours. A panel is dragged between panels and never over this
    // bar on purpose.
    if (!event.dataTransfer.types.includes(ITEM_BEING_DRAGGED)) return;
    // Which makes the bar somewhere a drag can be held at all: without it the
    // browser refuses the pointer and the drag reads as leaving the window.
    event.preventDefault();
    const now = Date.now();
    if (restingOn.current?.dashboardId !== dashboardId) {
      restingOn.current = { dashboardId, since: now };
      return;
    }
    const switchTo = dashboardToSwitchTo(restingOn.current, now, openDashboardId);
    if (!switchTo) return;
    restingOn.current = null;
    // A selection in the air goes with it, to be dropped on a Panel there
    // ("Keep a dragged selection across the Dashboard switch its drag makes",
    // issue 1218). Said before the switch, which is what ends one otherwise.
    if (openDashboardId) carryAcrossSwitch(dashboardScope(openDashboardId));
    void navigate({
      to: '/w/$workspaceId/d/$dashboardId',
      params: { workspaceId, dashboardId: switchTo },
      search: keepingTheOpenItem,
    });
  };

  /** Leaving a name starts the dwell over rather than counting the two together. */
  const leftIt = () => {
    restingOn.current = null;
  };

  /**
   * A row let go on a dashboard's name does nothing, and says so.
   *
   * `restOn` prevents the default on `dragover`, which is what makes a tab
   * somewhere a drag can be held at all - and that also makes it somewhere a
   * drop can *happen*. Without preventing the default here too, the browser
   * takes the drop itself and follows the text on the transfer as a link,
   * leaving the workspace. A tab is a place to pass over, not a place to land.
   */
  const droppedOnIt = (event: React.DragEvent) => {
    if (event.dataTransfer.types.includes(ITEM_BEING_DRAGGED)) event.preventDefault();
    restingOn.current = null;
  };

  /** The dashboard each thing is about, read from the list rather than kept
      beside the id: one deleted in another tab is gone from the next list, and
      a form open on a dashboard nothing holds would save into nothing. */
  const beingEdited = dashboards.find((d) => d.id === editing?.id);
  const beingDeleted = dashboards.find((d) => d.id === deleting);
  /** How many panels the question is about, which is what it says goes with it. */
  const panelsGoingWithIt = (data?.panels ?? []).filter(
    (panel) => panel.dashboardId === beingDeleted?.id,
  ).length;

  /**
   * Sends the name if it actually changed, and nothing otherwise: a form saved
   * with the box untouched must send no change at all, or it would carry the
   * name the form was opened with over an edit made somewhere else in the
   * meantime.
   *
   * **The form closes at the click.** The tab shows the new name at once
   * (`drawnAhead.ts`), and a name the server refuses goes back to the old one
   * with the server's words in the undo bar.
   */
  const saveForm = () => {
    if (!editing || !beingEdited) return;
    const named = editing.name.trim();
    if (!named) return;
    const was = beingEdited.name;
    if (named !== was) {
      send({
        name: 'rename_dashboard',
        payload: {
          commandId: uuidv7(),
          issuedAt: new Date().toISOString(),
          workspaceId,
          dashboardId: editing.id,
          name: named,
        },
      }).catch((failure: unknown) => {
        offerToUndo({ what: `“${was}” was not renamed to “${named}”. ${whyNot(failure)}` });
      });
    }
    setEditing(null);
  };

  /**
   * Deletes at the click: the tab is gone at once, and deleting the one you are
   * on moves on to the next at once, the workspace's own address deciding where
   * from the copy as drawn (`router.tsx`). A refusal brings the tab back and says
   * why in the undo bar.
   */
  const confirmDelete = (dashboardId: string) => {
    const was = dashboards.find((one) => one.id === dashboardId)?.name ?? 'The dashboard';
    // Before the question closes, which is what the focus effect below runs after.
    focusOwedAfterDeleting.current = dashboardId;
    send({
      name: 'delete_dashboard',
      payload: {
        commandId: uuidv7(),
        issuedAt: new Date().toISOString(),
        workspaceId,
        dashboardId,
      },
    }).catch((failure: unknown) => {
      if (focusOwedAfterDeleting.current === dashboardId) focusOwedAfterDeleting.current = null;
      offerToUndo({ what: `“${was}” was not deleted. ${whyNot(failure)}` });
    });
    setDeleting(null);
    // Deleting any other leaves the screen alone.
    if (dashboardId !== openDashboardId) return;
    void navigate({ to: '/w/$workspaceId', params: { workspaceId }, search: keepingTheOpenItem });
  };
  /**
   * The focus, once a delete has taken the tab it was asked from. It goes to
   * the tab you are on, which is the nearest thing to where you were: the
   * question closes by ceasing to exist rather than by being dismissed, so
   * nothing else puts the focus anywhere and it falls to the top of the page.
   * A frame later, because the question's own focus scope is still restoring as
   * it unmounts - onto a tab that is no longer there.
   */
  useEffect(() => {
    // Deleting the dashboard you were looking at moves the workspace on, and
    // until that lands the bar still draws the dashboard that has just gone -
    // from the snapshot in hand. So this waits for a dashboard that is not the
    // deleted one, and runs again on the one it lands on: what makes the focus
    // survive rather than being put on a tab about to be taken away.
    const deleted = focusOwedAfterDeleting.current;
    if (!deleted || beingDeleted) return;
    // Nowhere to put it: the Inbox is a screen of this workspace with no
    // dashboard current, so no tab is the one to land on. Forgotten rather
    // than kept, or opening any dashboard later - by hand, by the back button,
    // by a drag resting on its tab - would have the focus taken to it by a
    // delete made minutes ago. The strip does the same with its own debt.
    if (!openDashboardId) {
      focusOwedAfterDeleting.current = null;
      return;
    }
    if (openDashboardId === deleted) return;
    const tab = drag.strip.current?.querySelector<HTMLElement>('a.active');
    if (!tab) return;
    focusOwedAfterDeleting.current = null;
    // A frame later, because the question's own focus scope is still restoring
    // as it unmounts - onto a tab that is no longer there.
    const frame = requestAnimationFrame(() => tab.focus());
    return () => cancelAnimationFrame(frame);
  }, [beingDeleted, drag.strip, openDashboardId]);

  /**
   * Hides the tab, and leaves it for the first dashboard if it is the page on
   * screen: a page that is not in the bar is not somewhere to stay.
   */
  const hideAllItems = () => {
    setAllItemsTab(workspaceId, false);
    const first = dashboards[0];
    if (allItemsOpen && first) {
      void navigate({
        to: '/w/$workspaceId/d/$dashboardId',
        params: { workspaceId, dashboardId: first.id },
        search: keepingTheOpenItem,
      });
    }
  };

  /**
   * Collapsing the open Dashboard's Panels to their headers, which is a phone's
   * ("Collapse every Panel to its header on a phone", issue 784). Always on the
   * menu, and says why it cannot be chosen instead of going away.
   */
  const phone = isPhoneWidth(useScreenWidth());
  const asked = usePanelsCollapsed(openDashboardId);
  const openDashboardHasPanels = (data?.panels ?? []).some(
    (panel) => panel.dashboardId === openDashboardId,
  );
  const collapseEntry = (dashboard: Dashboard): MenuEntry[] =>
    dashboard.id !== openDashboardId
      ? []
      : asked.collapsed && phone
        ? [{ label: 'Open panels', indented: true, keepsFocus: true, onSelect: asked.open }]
        : [
            {
              label: 'Collapse panels',
              indented: true,
              keepsFocus: true,
              unavailable: !phone
                ? 'Only on a phone, where panels are drawn one above the next'
                : !openDashboardHasPanels
                  ? 'This dashboard has no panels'
                  : undefined,
              onSelect: asked.collapse,
            },
          ];

  /**
   * What can be done to this dashboard, all of it indented under the heading
   * that names it, with no divider among them. One entry for changing it
   * rather than a Rename beside it: the form is what renames, and it is where a
   * dashboard's second field will go when it has one. Nothing here makes a
   * Dashboard: that is the Workspace's menu.
   *
   * **A workspace's last dashboard cannot be deleted** - the one place the app
   * refuses to delete something, because a workspace with no dashboard has no
   * view at all (functional definition, "Container hierarchy"). The entry says
   * so rather than disappearing, and rather than being offered and then
   * refused.
   */
  // POC (phone): the bar names the open Dashboard alone, and its menu switches to the others.
  const switchEntries = (dashboard: Dashboard): MenuEntry[] =>
    roomForTheInbox
      ? []
      : [
          ...dashboards
            .filter((other) => other.id !== dashboard.id)
            .map((other) => ({
              label: `Go to ${other.name}`,
              onSelect: () => void navigate({ to: '/w/$workspaceId/d/$dashboardId', params: { workspaceId, dashboardId: other.id } }),
            })),
        ];
  const entriesFor = (dashboard: Dashboard): MenuEntry[] => [
    ...switchEntries(dashboard),
    {
      label: 'Edit…',
      indented: true,
      onSelect: (from: HTMLElement | null) => {
        setDeleting(null);
        askedFrom.current = from;
        setEditing({ id: dashboard.id, name: dashboard.name });
      },
    },
    {
      label: 'Delete',
      indented: true,
      destructive: true,
      unavailable: dashboards.length === 1 ? 'A workspace keeps its last dashboard' : undefined,
      onSelect: (from: HTMLElement | null) => {
        setEditing(null);
        askedFrom.current = from;
        setDeleting(dashboard.id);
      },
    },
    ...collapseEntry(dashboard),
    // Every row the open Dashboard's Panels show, picked in one go ("Select
    // across every panel of a dashboard", issue 863). On the open Dashboard's
    // menu only, since its Panels are the ones on screen to be picked.
    ...(dashboard.id === openDashboardId
      ? [
          {
            label: 'Select all items',
            indented: true,
            keepsFocus: true,
            onSelect: () => pickAll(dashboardScope(dashboard.id), shownOn(dashboardScope(dashboard.id), true)),
          },
        ]
      : []),
  ];

  /*
   * Plain text on the header, the one you are on bold with the accent's line
   * under it and no fill. The line is an inset shadow rather than a border so
   * the tab does not change height when it becomes the current one, which
   * would shuffle the whole strip by two pixels on every switch. It goes
   * through `.active` rather than through a comparison here so the router stays
   * the one thing that decides which tab is current.
   */
  const tabClass =
    'shrink-0 whitespace-nowrap px-2.5 pt-2 pb-3 text-sm text-ink-soft hover:text-ink-strong [&.active]:font-semibold [&.active]:text-ink-strong [&.active]:shadow-tab-underline';

  /** The way to put another panel on the open dashboard. Only where a dashboard is open, since the bar is drawn on the Inbox as well, where there is none to put a panel on. */
  const addPanel = openDashboardId && (
    <AddPanel workspaceId={workspaceId} dashboardId={openDashboardId} locked={openIsFiltered} />
  );

  return (
    <div className={`flex flex-1 items-end gap-2 ${roomForTheInbox ? 'min-w-60' : 'min-w-0'}`}>
    {/* The tabs scroll within themselves once there are more than fit. At a desk
        Add Panel is beside them rather than in them, so it stays in view; on a
        phone, whose row scrolls as one, it is the last thing in it. */}
    <nav
      ref={drag.strip}
      aria-label="Dashboards"
      className="flex min-w-0 items-end gap-1 overflow-x-auto [scrollbar-width:none] [&::-webkit-scrollbar]:hidden"
    >
      {/* Only where the Inbox is not already on screen. Where there is room it
          is a column beside the dashboards rather than one of them ("Show the
          Inbox beside the dashboards instead of as a tab", issue 117), and a
          tab that switched to something already in front of you is not a
          switch.

          **It carries none of the drag**, which is what keeps it fixed beside
          the dashboards: it is no dashboard of the workspace, so there is
          nothing to move and nowhere in the order to move it to. `placeAt`
          (`tabDrag.ts`) measures the tabs marked as this strip's, and this one
          is not among them - so a dashboard dropped to its left lands first
          among the dashboards rather than in front of the Inbox. */}
      {false && (
        <Link
          to="/w/$workspaceId/inbox"
          params={{ workspaceId }}
          search={keepingTheOpenItem}
          className={tabClass}
        >
          Inbox
        </Link>
      )}
      {shown.filter((dashboard) => roomForTheInbox || dashboard.id === openDashboardId).map((dashboard: Dashboard) => (
        <SurfaceMenu
          key={dashboard.id}
          label={`Actions for ${dashboard.name}`}
          heading={dashboard.name}
          entries={entriesFor(dashboard)}
        >
          <Link
            to="/w/$workspaceId/d/$dashboardId"
            params={{ workspaceId, dashboardId: dashboard.id }}
            search={keepingTheOpenItem}
            // What a panel drag reads to tell which dashboard a drop landed on
            // (`panels/dashboardDrop.ts`). A panel is moved with the pointer
            // rather than the browser's own drag-and-drop (`PanelCard.tsx`),
            // so there is no `drop` event here for it to arrive as - the board
            // hit-tests this element's own rectangle against where the
            // pointer let go instead.
            //
            // The same id also arrives below as `data-tab-id`, which is what
            // the tab's own drag measures: that one is the contract of a strip
            // rather than of this bar, and the workspaces above carry it too.
            data-dashboard-tab-id={dashboard.id}
            // An *item* is dragged onto a tab to switch to it, which is the
            // browser's own drag-and-drop with its own events; dragging the tab
            // itself is the pointer's (`tabDrag.ts`). So the two gestures can
            // sit on one element without either reading as the other.
            onDragOver={(event) => restOn(event, dashboard.id)}
            onDragLeave={leftIt}
            onDrop={droppedOnIt}
            onClick={opensOnPress(dashboard.id === openDashboardId)}
            {...drag.tabProps(dashboard.id)}
            className={`${tabClass}${drag.inTheAir === dashboard.id ? ' opacity-60' : ''}`}
          >
            <span className="inline-flex items-center gap-1.5">
              {dashboard.name}
              {(dashboard.id === openDashboardId || filteredIds.has(dashboard.id)) && (
                <FilterFunnel
                  filtered={filteredIds.has(dashboard.id)}
                  /* Only the tab you are on has a funnel to press; on another
                     it is a sign, and a press on it is a press on the tab. */
                  pressable={dashboard.id === openDashboardId}
                  barOpen={filterBarOpen}
                  onPress={() => {
                    // Open: clears the filter and closes the bar with it, so a
                    // filter is never on out of sight. Closed: opens the bar.
                    if (filterBarOpen || openIsFiltered) {
                      setOpenFilter(NO_DASHBOARD_FILTER);
                      setFilterBarOpen(false);
                    } else {
                      setFilterBarOpen(true);
                      scrollDashboardToTop();
                    }
                  }}
                />
              )}
              {/* The one you are on opens its menu on a press; the caret says so. */}
              {dashboard.id === openDashboardId && <Caret />}
            </span>
          </Link>
        </SurfaceMenu>
      ))}
      {allItemsOn && (
        // After the dashboards. Not one of them: it carries
        // none of the tab drag, so it stays where it is while they move.
        <SurfaceMenu
          label="Actions for All items"
          heading="All items"
          entries={[{ label: 'Hide All items tab', indented: true, onSelect: hideAllItems }]}
        >
          <Link
            to="/w/$workspaceId/items"
            params={{ workspaceId }}
            search={keepingTheOpenItem}
            onClick={opensOnPress(allItemsOpen)}
            className={tabClass}
          >
            <span className="inline-flex items-center gap-1.5">
              All items
              {(allItemsOpen || allItemsFiltered) && (
                <FilterFunnel
                  subject="All items"
                  filtered={allItemsFiltered}
                  pressable={allItemsOpen}
                  barOpen={allItemsBarOpen}
                  onPress={() => {
                    // As a dashboard's: open clears and closes, closed opens.
                    if (allItemsBarOpen || allItemsFiltered) {
                      setAllItemsFilter(NO_DASHBOARD_FILTER);
                      setAllItemsBarOpen(false);
                    } else {
                      setAllItemsBarOpen(true);
                      scrollDashboardToTop();
                    }
                  }}
                />
              )}
              {allItemsOpen && <Caret />}
            </span>
          </Link>
        </SurfaceMenu>
      )}
      {!roomForTheInbox && addPanel}
    </nav>
      {roomForTheInbox && addPanel}

      {beingEdited && editing && (
        <RowForm
          title={`Edit ${beingEdited.name}`}
          name={editing.name}
          nameLabel={`Name of ${beingEdited.name}`}
          onName={(named) => setEditing({ ...editing, name: named })}
          saving={false}
          returnFocusTo={askedFrom.current}
          onCancel={() => setEditing(null)}
          onSave={saveForm}
        />
      )}

      {beingDeleted && (
        <DeleteQuestion
          open
          question={deleteQuestion(
            beingDeleted.name,
            panelsGoingWithIt,
            filtersUsingDashboard(beingDeleted.id, data?.panels ?? [], dashboards),
            stagesLostWith(data, beingDeleted.id),
          )}
          confirmLabel={`Yes, delete ${beingDeleted.name}`}
          returnFocusTo={askedFrom.current}
          onCancel={() => setDeleting(null)}
          onConfirm={() => confirmDelete(beingDeleted.id)}
        />
      )}
    </div>
  );
}

/**
 * Opening the filter bar starts from the first Panels with the bar above them,
 * so the press is never out of sight. Only opening does this: clearing, and
 * switching to a filtered tab, leave the scroll where it is.
 */
function scrollDashboardToTop() {
  document.querySelector('[data-drag-scroll="dashboard"]')?.scrollTo({ top: 0 });
}

/**
 * The funnel on a dashboard's tab: filled where a Dashboard filter is on, and
 * on the tab you are on a button that opens the filter bar, or clears the
 * filter and closes it.
 */
function FilterFunnel({
  subject = 'dashboard',
  filtered,
  pressable,
  barOpen,
  onPress,
}: {
  /** What is filtered: a dashboard, or the *All items* table. */
  subject?: 'dashboard' | 'All items';
  filtered: boolean;
  pressable: boolean;
  barOpen: boolean;
  onPress: () => void;
}) {
  const label = pressable
    ? barOpen || filtered
      ? 'Clear the filter and close it'
      : `Filter ${subject === 'dashboard' ? 'this dashboard' : subject}`
    : `${subject === 'dashboard' ? 'This dashboard' : subject} is filtered`;
  return (
    <span
      role={pressable ? 'button' : 'img'}
      aria-label={label}
      title={label}
      className={`inline-flex rounded p-0.5 ${filtered ? 'text-accent' : 'text-ink-faint hover:text-ink'} ${
        pressable ? 'cursor-pointer hover:bg-shade/8' : ''
      }`}
      // The tab is dragged by the pointer (`tabDrag.ts`) and is a link, so a
      // press on the funnel must be neither.
      onPointerDown={(event) => {
        if (pressable) event.stopPropagation();
      }}
      onClick={(event) => {
        if (!pressable) return;
        event.preventDefault();
        event.stopPropagation();
        onPress();
      }}
      // Reachable from the keyboard like any button, which a span is not on
      // its own - and the key stays the funnel's rather than the tab link's.
      tabIndex={pressable ? 0 : undefined}
      onKeyDown={(event) => {
        if (!pressable || (event.key !== 'Enter' && event.key !== ' ')) return;
        event.preventDefault();
        event.stopPropagation();
        onPress();
      }}
    >
      <FunnelGlyph filled={filtered} />
    </span>
  );
}

/**
 * The way to put another panel on the dashboard you are looking at.
 *
 * **In the bar rather than at the foot of the board** ("Pick the layout you are
 * on, by name"). It was a hairline strip under the panels, which could say that
 * a panel would appear but not where - and on a dashboard whose panels did not
 * fill the screen it read as a rule drawn across the middle of an empty page.
 * Worded and outlined, at the right end of the header's row, beside the tabs
 * rather than among them so it stays in view however many there are.
 *
 * **The name is asked for in a dialog** (NameQuestion), not in a field grown
 * here, which would push the controls beside it out from under the pointer.
 *
 * The command is here rather than on the board because this is all it needs -
 * the workspace and the dashboard - and the server puts the new panel into
 * every layout of that dashboard itself (command-service.ts).
 */
export function AddPanel({
  workspaceId,
  dashboardId,
  locked,
  phone = false,
}: {
  workspaceId: string;
  dashboardId: string;
  locked: boolean;
  /** POC (phone): drawn as the last card of the Panel list rather than a button on the bar. */
  phone?: boolean;
}) {
  const [naming, setNaming] = useState<string | null>(null);
  /**
   * What the new panel holds, asked here because here is the only place it can
   * be: it is settled when the panel is made and never after
   * (`panelKindSchema`), so a panel added without being asked would be a panel
   * of items nobody chose.
   */
  const [kind, setKind] = useState<PanelKind | 'section'>('items');
  const send = useSendCommand();
  const offerToUndo = useUndo();
  const button = useRef<HTMLButtonElement>(null);
  const { data } = useSnapshot(workspaceId);
  const section = kind === 'section';

  /**
   * Adds at the click: the dialog closes and the Panel or Section is on the
   * board before the server has answered (`drawnAhead.ts`), and a refusal takes
   * it away and says why in the undo bar.
   */
  const add = () => {
    const trimmed = (naming ?? '').trim();
    if (!trimmed) return;
    const notAdded = (failure: unknown) =>
      offerToUndo({ what: `The ${section ? 'section ' : ''}“${trimmed}” was not added. ${whyNot(failure)}` });
    setNaming(null);
    if (section) {
      // A Section is a row of the Dashboard's one Layout, so it is added by
      // saving the arrangement on screen with it at the foot - which makes the
      // Layout, from the Panels as drawn, where nobody has arranged one yet.
      const layout = data?.layouts.find((one) => one.dashboardId === dashboardId) ?? null;
      const rows =
        boardRowsOf(dashboardId) ??
        drawnRows(
          layout,
          (data?.panels ?? []).filter((panel) => panel.dashboardId === dashboardId),
          window.innerWidth,
        );
      send({
        name: 'save_layout',
        payload: {
          commandId: uuidv7(),
          issuedAt: new Date().toISOString(),
          workspaceId,
          dashboardId,
          layoutId: layout?.id ?? uuidv7(),
          carriesSections: true,
          rows: rowsToSave(withSectionAdded(rows, trimmed)),
        },
      }).catch(notAdded);
      return;
    }
    send({
      name: 'add_panel',
      payload: {
        commandId: uuidv7(),
        issuedAt: new Date().toISOString(),
        workspaceId,
        dashboardId,
        panelId: uuidv7(),
        name: trimmed,
        kind,
      },
    }).catch(notAdded);
  };

  return (
    <>
      <button
        type="button"
        ref={button}
        disabled={locked}
        title={locked ? 'Clear the dashboard filter to add a panel' : undefined}
        onClick={() => {
          // Back to Items every time it opens. The kind is not a preference -
          // it is a question about the panel being made now, and carrying the
          // last answer into it would decide it for somebody who never looked.
          setKind('items');
          setNaming('');
        }}
        // What the empty Dashboard's invitation presses (`EmptyDashboard.tsx`).
        data-add-panel=""
        className={
          phone
            ? 'min-h-14 w-full rounded-lg border border-dashed border-shade/20 text-base font-medium text-accent-deep disabled:opacity-40'
            : 'mb-2 ml-auto shrink-0 whitespace-nowrap rounded-md border border-shade/15 bg-card px-3 py-1.5 text-sm font-medium text-ink hover:bg-accent-tint hover:text-accent-deep focus-visible:outline-2 focus-visible:outline-accent disabled:opacity-40'
        }
      >
        {phone ? '+ Add a Panel' : 'Add Panel'}
      </button>
      <NameQuestion
        open={naming !== null}
        question={section ? 'What is the new section called?' : 'What is the new panel called?'}
        explains={section ? WHAT_A_SECTION_IS : WHEN_TO_MAKE_ONE.panel}
        {...(section ? {} : { showMe: 'panel' as const })}
        wide
        alsoAsks={<WhatItHolds kind={kind} onKindChange={setKind} />}
        fieldLabel={section ? 'Title of the new section' : 'Name of the new panel'}
        placeholder="One-on-ones, Waiting on…"
        submitLabel="Add"
        name={naming ?? ''}
        onNameChange={setNaming}
        onSubmit={add}
        onCancel={() => setNaming(null)}
        returnFocusTo={button.current}
      />
    </>
  );
}

/**
 * What the new panel holds, asked in the same breath as its name.
 *
 * **The choices are in the naming question rather than controls on the bar.**
 * The bar already carries the dashboards and Add Panel, and another control
 * would push one of them off a laptop. It is also the honest shape:
 * this is one decision, made at the only moment it can be made. A Section is
 * among them though it is no Panel, since it is added where a board's
 * structure is added.
 *
 * Radios rather than buttons, because that is what a choice between exclusive
 * answers is - and what gives a keyboard the arrow keys and a screen reader
 * "one of four". The circles are hidden and the whole card is the target,
 * which is why the label carries the focus ring.
 */
function WhatItHolds({
  kind,
  onKindChange,
}: {
  kind: PanelKind | 'section';
  onKindChange: (kind: PanelKind | 'section') => void;
}) {
  return (
    <fieldset className="mt-6">
      {/* `block` and a margin, not padding: a legend is laid out in the
          fieldset's top border rather than in its content box, so padding on
          either moves everything except the words. */}
      <legend className="mb-2 block text-xs font-semibold uppercase tracking-wide text-ink-faint">
        What it holds
      </legend>
      <div className="grid grid-cols-1 gap-2 md:grid-cols-4">
        {WHAT_A_PANEL_HOLDS.map((choice) => (
          <label
            key={choice.kind}
            className={`flex cursor-pointer items-center gap-3 rounded-md border px-3 py-2 text-sm md:flex-col md:items-stretch md:gap-2 has-[:focus-visible]:outline-2 has-[:focus-visible]:outline-accent ${
              kind === choice.kind
                ? 'border-accent bg-accent-tint text-accent-deep'
                : 'border-shade/10 hover:bg-accent-tint/50'
            }`}
          >
            <input
              type="radio"
              name="panel-kind"
              value={choice.kind}
              className="sr-only"
              checked={kind === choice.kind}
              onChange={() => onKindChange(choice.kind)}
            />
            <PanelKindPicture kind={choice.kind} className="h-auto w-20 shrink-0 md:w-full" />
            <span className="min-w-0">
              <span className="block font-medium">{choice.label}</span>
              <span className="block pt-0.5 text-xs text-ink-soft">{choice.says}</span>
            </span>
          </label>
        ))}
      </div>
    </fieldset>
  );
}

/** The question deleting asks: what goes with it, then the stages its Items lose, where any do. */
function deleteQuestion(
  name: string,
  panels: number,
  filters: readonly { filter: { name: string }; leftEmpty: boolean }[],
  loses: string | null = null,
): string {
  const question = withFilters(name, panels, filters);
  return loses ? `${question} ${loses}` : question;
}

/** The line naming the Items whose stage goes with the Dashboard's Panels ("One flow per Item", issue 1993), or null where none does. */
function stagesLostWith(data: ReturnType<typeof useSnapshot>['data'], dashboardId: string): string | null {
  if (!data) return null;
  const { panelIds, itemIds } = onDashboard(data, dashboardId);
  return stageLossLine(lossesOf(data, itemIds, { kind: 'panel-gone', panelIds }), { kind: 'panel-gone' });
}

/**
 * What deleting takes with it, in the words a person would use.
 *
 * Panels are what a dashboard holds ("Panels on a dashboard, with
 * per-screen-size layouts", issue 33), so the count is the whole of the answer
 * and a dashboard with none says so rather than saying "0 panels".
 *
 * The count is never missing the way a workspace's item count can be. It comes
 * from the same snapshot the tabs are drawn from, so a tab on screen always has
 * its panels in hand and there is nothing to wait for.
 */
function withFilters(
  name: string,
  panels: number,
  filters: readonly { filter: { name: string }; leftEmpty: boolean }[],
): string {
  const goesWith =
    panels === 0
      ? `Delete ${name}? There is nothing on it.`
      : panels === 1
        ? `Delete ${name}? Its one panel goes with it.`
        : `Delete ${name}? Its ${panels} panels go with it.`;
  if (filters.length === 0) return goesWith;
  // Named, as deleting a Panel names the Filters that look at it
  // (`deletePanelQuestion`, PanelBoard.tsx): "Include or exclude a Dashboard in
  // a Filter panel's conditions", issue 985.
  const uses = filters.length === 1 ? 'uses' : 'use';
  const names = joinedBy(
    filters.map((one) => one.filter.name),
    'and',
  );
  const emptied = filters.filter((one) => one.leftEmpty).map((one) => one.filter.name);
  const emptyClause = emptied.length > 0 ? ` ${joinedBy(emptied, 'and')} will then show nothing.` : '';
  return `${goesWith} ${names} ${uses} it as a Dashboard condition.${emptyClause}`;
}
