import { Suspense, lazy, useEffect, useRef, useState } from 'react';
import { useNavigate } from '@tanstack/react-router';
import {
  NO_CONDITIONS,
  panelGathers,
  panelHoldsRows,
  panelIsAWhiteboard,
  panelIsBoard,
  panelIsDueBoard,
  panelTakesItems,
  type PanelContents,
  type PanelView,
  type Dashboard,
  type Item,
  type Panel,
  sortOf,
  categoriesDrawn,
  datesDrawn,
  groupingOf,
  inDayOrder,
  itemsOnPanel,
  type PanelGrouping,
} from '@cockpit/shared';
import type { FilterGroup } from '@cockpit/shared';
import { ITEM_BEING_DRAGGED } from '../dropAt';
import { swatchInk, swatchTint } from '../panelColour';
import { saysWhatItShows } from '../filters';
import { saysHowItIsSorted } from '../sorting';
import { ItemList } from './ItemList';
import { WhateverTheQuestionDoes } from './WhateverTheQuestionDoes';
import { dashboardScope, pickAll, selectionNow, updateSelection, type Selection } from '../selection';
import { focusLastPicked } from '../focusLastPicked';
import { useOpenCaptureOn } from '../captureOpener';
import { SurfaceMenu, SurfaceMenuButton, menuButtonClassName, opensOnKey, opensOnActivate } from './Menu';
import { setLaterShown } from '../laterItems';
import { FIT_BOARD_IN_PANEL, opensOnOnePress } from '../whiteboard/pictureOpens';
import { useRoomForTheInbox } from '../roomForTheInbox';
import { useOpenReadingDigest } from '../settingsOpener';
import { useSnapshot } from '../api/useSnapshot';
import {
  NOTHING_CHOSEN_TO_SHOW,
  NOTHING_FILED_HERE,
  NOTHING_MATCHES_YET,
} from '../whatThingsAre';

/** A Panel switched to a board, fetched only once one is drawn so a list's first paint never carries it ("Board view: a Panel can only be a list", issue 1896); the list stands in if it does not arrive. */
const StageBoard = lazy(() => import('./StageBoard'));
/** A Panel switched to a board with a column per due date, fetched the same way ("Panels: tasks can't be seen or planned by when they are due…", issue 2220). */
const DueBoard = lazy(() => import('./DueBoard'));

/** The views a Panel of items or a Filter is drawn as, in the order the header's control lists them, and what the menu and each button say. */
const VIEWS = ['list', 'board', 'due'] as const;
const VIEW_NAMES: Record<PanelView, string> = { list: 'list', board: 'board', due: 'board by due date' };

/** What greys the category switch under Manual, said on hover, on a tap and in the menu (issue 2017). */
const CATEGORIES_NEED_A_SORT = 'Categories need a sort: choose one in Settings › Sort.';

/**
 * A whiteboard Panel's board, at a desk the live one worked in place and elsewhere a still picture of it, in the
 * whiteboard's own chunk, fetched once a Dashboard holding one is drawn ("Whiteboard Panels: the whiteboard is a pane
 * every Dashboard carries…", issue 1917; "Whiteboard Panel: on a Dashboard it is a still picture you cannot pick,
 * unpick or drop on like other Panels", issue 2031).
 */
const Whiteboard = lazy(() => import('../whiteboard/Whiteboard'));
const BoardPicture = lazy(() => import('../whiteboard/Whiteboard').then((chunk) => ({ default: chunk.BoardPicture })));

/**
 * One panel on a dashboard: a titled box you can move, resize and rename in
 * place ("Panels on a dashboard, with per-screen-size layouts", issue 33).
 *
 * **It holds the items filed into it, gathers them by a rule** ("Add a
 * Filter panel that shows every filed item due in a window", issue 463), **or
 * is a whiteboard drawn as a picture** (issue 1917), and which is settled when
 * the panel is made. Items come in the order they were
 * filed ("Panels hold the items filed into them, and the Inbox holds the rest",
 * issue 36) unless the panel is sorted by their fields ("Sort a panel of items
 * by the fields you choose", issue 526); a rule for what *arrives* in a panel
 * on its own is configuration it does not have yet ("Panel configuration:
 * connections and free-text description", issue 35).
 *
 * **Moving is under the pointer.** Dragging the header onto another panel
 * joins that panel's row, and into the gap between two rows takes a row of
 * its own. **A panel has no size of its own**: it fills
 * its share of its row, and the row is what carries a height - so both are set
 * by dragging the lines the *row* is drawn with, and neither is a control on
 * the panel (`PanelBoard`, `RowSeam` and `ColumnLine`).
 */

/**
 * The gap between two panels, in pixels.
 *
 * **Four pixels, not twelve.** The gap used to be the air a floating card needs
 * around its shadow; a panel is now a header on the sheet with its list sunk
 * into it, so what is between two panels is a seam rather than a margin
 * ("Cockpit Shell Explorations", artboard 2c).
 */
export const PANEL_GAP = 4;

/**
 * What a header control wears so it shows only while the pointer is on the
 * Panel, a control in the header has the focus or the header's menu is open,
 * and always where there is no pointer to rest (a phone, a tablet). Hidden
 * controls stay in the tab order, and focusing one shows them all.
 */
const SHOWN_UNDER_THE_POINTER =
  'pointer-fine:opacity-0 pointer-fine:transition-opacity pointer-fine:group-hover/panel:opacity-100 pointer-fine:group-focus-within:opacity-100 pointer-fine:group-data-[state=open]:opacity-100';
/** The header's own fill under a control, so one that shows over the end of the name hides it rather than printing through. */
const OVER_THE_TITLE = 'pointer-fine:bg-inherit';

export interface PanelCardProps {
  panel: Panel;
  /** Which workspace's items these are, which every change to one has to name. */
  workspaceId: string;
  /** What is filed on this panel, in order. Where it is grouped by date, drawn a day at a time, newest first, each day in this order (`datesDrawn`). */
  items: readonly Item[];
  /**
   * A Filter's rows under a heading each, when it is grouped ("Group a Filter
   * panel's items by the Dashboard or Panel they are filed on", issue 805).
   * Absent where the Filter is not, and on every other Panel.
   */
  groups?: readonly FilterGroup[] | undefined;
  /**
   * How many rows a Panel of Items sets aside as due more than 30 days out
   * (`panelRows`), and whether it shows them. The header says how many are
   * set aside, and the menu offers to show or hide them.
   */
  later?: number;
  laterShown?: boolean;
  /** The workspace's own Panels - what a Filter's funnel reads a Panel condition's values back against. */
  panelsInWorkspace: readonly Panel[];
  /** The Workspace's Dashboards, which name a Filter's Dashboard condition in its funnel sentence. */
  dashboards: readonly Dashboard[];
  /**
   * Asked to open the form that holds this Panel's name and settings ("Change a
   * Panel's name and settings in one Panel settings form", issue 1206).
   */
  onSettings: (openedFrom: HTMLElement | null) => void;
  onDelete: (openedFrom: HTMLElement | null) => void;
  /** Whether the workspace has anywhere else to move this panel to. */
  canMoveToAnotherDashboard: boolean;
  /** POC: the dashboard is filtered. */
  dashboardFiltered?: boolean;
  onMoveToAnotherDashboard: (openedFrom: HTMLElement | null) => void;
  /**
   * Asked to open the question that says what this Filter shows. Never called
   * for any other panel, which is not offered the entry.
   */
  onFilter: (openedFrom: HTMLElement | null) => void;
  /**
   * Asked to draw this Panel as a list, a board by step or a board by due date, saved on the Panel ("Board
   * view: a Panel can only be a list", issue 1896).
   */
  onView?: (view: PanelView) => void;
  /**
   * Asked to group the Panel by category, by date or by neither, saved on the Panel ("Reading digest: a Panel can't show which day its Items came
   * in…", issue 2444, after "Item categories: showing them is a Sort criterion you have to edit the sort for…", issue 2017). Offered on a
   * Panel of items that is not a board by due date.
   */
  onGroup?: (grouping: PanelGrouping) => void;
  /** What a board's Done is worked out from, which the board itself reads (`finishedRows`); only a board uses it. */
  contents: PanelContents;
  /**
   * That this is the panel in the air, so it can say so. The board knows
   * which one it is; the card is what draws it.
   */
  lifted: boolean;
  /**
   * That a Panel is in the air somewhere on the board: this one is then drawn
   * as its header alone, whatever it holds, so the whole arrangement is in view
   * at once.
   */
  collapsed?: boolean;
  /**
   * The grab, and the whole of what this reports.
   *
   * **The board takes the gesture from here**, pointer and all. A panel that
   * moves to another row is drawn under a different parent, so React unmounts
   * and remounts it - and a capture taken on this header goes with the node
   * it was taken on. The drag would then answer the first move and die. The
   * board's own element outlives every rearrangement, which is why it is the
   * one that holds the pointer.
   *
   * Null where the board offers no rearranging (a phone): the header is then
   * no handle, with no grab and no cursor saying there is one.
   */
  onPickUp: ((pointerId: number) => void) | null;
}

export function PanelCard({
  panel,
  workspaceId,
  items: itemsAsGiven,
  groups,
  later = 0,
  laterShown = false,
  panelsInWorkspace,
  dashboards,
  onSettings,
  onDelete,
  canMoveToAnotherDashboard,
  dashboardFiltered = false,
  onMoveToAnotherDashboard,
  onFilter,
  onView,
  onGroup,
  contents,
  lifted,
  collapsed = false,
  onPickUp,
}: PanelCardProps) {
  // What this panel is made of, and so what its menu offers.
  const filter = panelGathers(panel) ? (panel.filter ?? NO_CONDITIONS) : null;
  /**
   * Whether it has rows at all: a Panel of a kind this release cannot draw
   * ("Whiteboard Panels: Panel kinds are a database rule…", issue 1916) is drawn
   * with its name, colour and menu, and nothing in it.
   */
  const holdsRows = panelHoldsRows(panel);
  /**
   * Adding an Item here opens Capture holding this Panel. Only a Panel of
   * Items has one: nothing is filed into a Filter.
   */
  const openCaptureOn = useOpenCaptureOn();
  const addHere =
    openCaptureOn && panelTakesItems(panel)
      ? () => openCaptureOn({ panelId: panel.id, name: panel.name, workspaceId, dashboardId: panel.dashboardId })
      : null;
  /** What the funnel reads back on hover, and the whole of what a Filter's state is. */
  const shows = filter
    ? saysWhatItShows(filter.sets, panelsInWorkspace, filter.groupBy, dashboards)
    : null;
  /**
   * How a Panel is sorted, read back as a sentence by the mark beside its name
   * - and null while it is Manual, or a Filter nobody has sorted, when there is
   * no mark.
   */
  const sort = sortOf(panel);
  const sortedAs = sort ? saysHowItIsSorted(sort) : null;
  /** Whether its rows go under a heading per category (issues 1998 and 2017): switched on, and sorted so each heading has an order. A Filter files nothing, so it draws none. */
  const headed = categoriesDrawn(panel);
  /** How it groups its rows: by category, by the day they were created, or not (issue 2444). */
  const grouping = groupingOf(panel);
  /** Whether it is drawn as a board with a column per due date, which draws no headings: a card names its category as a label. */
  const byDue = panelIsDueBoard(panel);
  /** Whether its rows go under a heading per day they were created, which a board by due date does not draw. */
  const dated = datesDrawn(panel) && !byDue;
  /** The rows as they are drawn: a day at a time, newest day first, where grouped by date. */
  const items = dated ? inDayOrder(itemsAsGiven, new Date()) : itemsAsGiven;
  /** Whether the Panel can be grouped at all, which its menu offers: a Panel of items that is not a board by due date. */
  const canGroup = onGroup !== undefined && !byDue && panelTakesItems(panel);
  /** The two buttons on the header stand only where the Panel is grouped or holds a category (issue 2444). */
  const canSwitchCategories =
    canGroup &&
    (grouping !== 'none' ||
      itemsOnPanel(contents.items, contents.filings, panel.id).some((item) => (item.category?.trim() ?? '') !== ''));
  /** Why the switch is greyed: a heading has no order to stand in under Manual. */
  const needsASort = sort === null ? CATEGORIES_NEED_A_SORT : null;
  /** The line a tap on the greyed switch says, where hovering cannot (a phone). */
  const [saying, say] = useState<string | null>(null);
  useEffect(() => {
    if (saying === null) return;
    const timer = setTimeout(() => say(null), 4000);
    return () => clearTimeout(timer);
  }, [saying]);
  /** The colour it is drawn in on its header and border, and nowhere else; none is the accent as before. */
  const colour = panel.colour ?? null;
  /** Whether it is drawn as a board, and the switch that changes it, on a Panel of items or a Filter. */
  const board = panelIsBoard(panel);
  /** Which of the three it is drawn as; the other two are what the header's control and the menu offer. */
  const drawnAs: PanelView = byDue ? 'due' : board ? 'board' : 'list';
  const switchesView = holdsRows && onView !== undefined;
  // Switched between list, board and board by due date by a press in this tab, keyboard focus moves from the switch to the last picked Item
  // in this Panel, where the Panel draws it. Not on the stored view changing, which another tab or device can do while
  // someone is typing here.
  const stopFocusing = useRef<(() => void) | null>(null);
  // What a press on the whiteboard Panel's blank space found picked, which the board ends as the press goes down: a
  // double-click there puts it back. Only a pick found, and only one from the last second, so a later double-click on
  // blank space with nothing picked is not given an old one.
  const pickedBeforeBlankPress = useRef<{ pick: Selection; at: number } | null>(null);
  useEffect(() => () => stopFocusing.current?.(), []);
  const switchTo = (view: PanelView) => {
    onView?.(view);
    stopFocusing.current?.();
    const cell = document.querySelector(`[data-panel-cell="${panel.id}"]`);
    if (!cell) return;
    stopFocusing.current = focusLastPicked(dashboardScope(panel.dashboardId), cell, (row) => (row.closest('[data-board]') !== null) === (view !== 'list'));
  };
  /**
   * A whiteboard is drawn as the live board at a desk and as a still picture
   * elsewhere, and opened to draw at its own address (issues 1917 and 2031):
   * **Open** on its header or in its menu, a double-click on blank board space
   * or on the picture from a mouse, or a tap on the picture from a finger, on a
   * phone opening it to look at.
   */
  const whiteboard = panelIsAWhiteboard(panel);
  const atADesk = useRoomForTheInbox();
  const openDigest = useOpenReadingDigest();
  const { data } = useSnapshot(workspaceId);
  const navigate = useNavigate();
  const open = whiteboard
    ? () =>
        void navigate({
          to: '/w/$workspaceId/d/$dashboardId/whiteboard/$panelId',
          params: { workspaceId, dashboardId: panel.dashboardId, panelId: panel.id },
        })
    : null;

  /** The Panel's rows as a list: what is drawn, or what stands in while the board loads. */
  const list = (
    <ItemList
      workspaceId={workspaceId}
      items={items}
      groups={groups}
      openDashboardId={panel.dashboardId}
      panelId={panel.id}
      // A Filter's rows are gathered rather than filed, so nothing is
      // dropped here, nothing is reordered, and no row offers to be
      // removed from a panel it was never put on.
      gathered={filter !== null}
      hidden={collapsed}
      columns={panel.columns}
      // A sorted Panel's rows go where the sort puts them, so none is
      // dragged to a new place in it.
      sorted={(sortedAs !== null || dashboardFiltered) && filter === null}
      categoryHeaded={headed}
      dateHeaded={dated}
      emptyMessage={
        filter
          ? filter.sets.length === 0
            ? NOTHING_CHOSEN_TO_SHOW
            : NOTHING_MATCHES_YET
          : NOTHING_FILED_HERE
      }
    />
  );

  return (
    <section
      aria-label={panel.name}
      // Where a panel lands is measured off the rows rather than caught by a
      // drop target of its own: a drag moves the panels as it goes
      // (`panels/dragging.ts`), so the board reads the arrangement it is
      // drawing and there is nothing here to hit. What is still dropped *on* a
      // panel is an item, and that is the list's own target, further in.
      data-panel-cell={panel.id}
      // The border in the Panel's colour, solid and a little heavier than the
      // hairline, so it reads at a glance down a list.
      style={colour ? { borderColor: swatchInk(colour), borderStyle: 'solid', borderWidth: 2 } : undefined}
      // A card: the card colour with a light edge, on the page's lighter
      // ground, with its rows drawn straight on it.
      //
      // Lifted, and saying so: the panel in the air is drawn back and outlined
      // in its slot while the board moves it about. Without it the gesture had
      // no sign at all that anything had been picked up.
      //
      // `min-h-0` for the reason `min-w-0` is already here: a grid item's
      // automatic minimum size is its content's, on both axes, so without it a
      // row dragged shorter than what is on this panel left the panel at its
      // old height regardless - nothing to shrink into, and nothing to scroll
      // ("A Panel doesn't shrink or scroll to fit a shorter dashboard row",
      // issue 432).
      className={`group/panel flex min-h-0 min-w-0 flex-col rounded-xl border border-shade/10 bg-card ${
        lifted ? 'opacity-40 outline-2 outline-dashed outline-accent' : ''
      }`}
    >
      {/* `@container` so the header can be drawn to the panel's own width
          rather than the screen's. On a wrapper because a container query asks
          about an *ancestor*, and around the header alone because a container
          is a containing block for `fixed`: on the whole panel it would trap
          the selection bar a narrow screen pins to its foot (`SelectionBar.tsx`). */}
      <div className="@container">
        <SurfaceMenu
          label={`Actions for ${panel.name}`}
          entries={[
            // The header's Open by another door, for a keyboard and a long press.
            ...(open ? [{ label: 'Open', onSelect: open }] : []),
            // The header's + by another door, for a keyboard and a long press.
            ...(addHere ? [{ label: 'Add an item…', onSelect: addHere }] : []),
            // Every row this Panel shows, added to what is picked on the
            // Dashboard ("Select across every panel of a dashboard",
            // issue 863). Always there on a Panel with rows to pick, and
            // saying why when it has none. Its own group, so Settings keeps
            // its place under a line.
            ...(holdsRows
              ? [
                  {
                    label: 'Select all',
                    keepsFocus: true,
                    unavailable: items.length === 0 ? 'This panel has no items' : undefined,
                    onSelect: () =>
                      pickAll(
                        dashboardScope(panel.dashboardId),
                        items.map((item) => item.id),
                      ),
                  },
                ]
              : []),
            // Items due more than 30 days out, set aside while this Panel
            // hides them (issue 1873); only while it holds one.
            ...(panelTakesItems(panel) && later > 0 && !laterShown
              ? [{ label: later === 1 ? 'Show 1 later item' : `Show ${later} later items`, onSelect: () => setLaterShown(panel.id, true) }]
              : []),
            ...(panelTakesItems(panel) && laterShown && later > 0
              ? [{ label: 'Hide later items', onSelect: () => setLaterShown(panel.id, false) }]
              : []),
            // The name and every setting of the Panel, in one form: nothing
            // else here changes them ("Change a Panel's name and settings in
            // one Panel settings form", issue 1206).
            { label: 'Settings…', separatorBefore: true, onSelect: onSettings },
            // Only on a Filter: a panel with nothing to gather has no
            // conditions for this to be about.
            ...(filter ? [{ label: 'Filter…', onSelect: onFilter }] : []),
            // The other way to draw it, for a keyboard and where the header has no room for the switch ("Board view: a Panel can only be a list", issue 1896).
            ...(switchesView
              ? VIEWS.filter((view) => view !== drawnAs).map((view) => ({ label: `Show as ${VIEW_NAMES[view]}`, onSelect: () => switchTo(view) }))
              : []),
            // The grouping by another door, for a keyboard and where the header has no room for the buttons (issues 2017 and 2444). One choice: picking one replaces the other.
            ...(canGroup
              ? [
                  {
                    label: grouping === 'date' ? 'Stop grouping by date' : 'Group by date',
                    onSelect: () => onGroup(grouping === 'date' ? 'none' : 'date'),
                  },
                  {
                    label: grouping === 'category' ? 'Stop grouping by category' : 'Group by category',
                    unavailable: needsASort ?? undefined,
                    onSelect: () => onGroup(grouping === 'category' ? 'none' : 'category'),
                  },
                ]
              : []),
            {
              label: 'Move to another dashboard',
              unavailable: dashboardFiltered
                ? 'Clear the dashboard filter to move a panel'
                : canMoveToAnotherDashboard
                  ? undefined
                  : 'This workspace has no other dashboard',
              onSelect: onMoveToAnotherDashboard,
            },
            { label: 'Delete', destructive: true, onSelect: onDelete },
          ]}
        >
          <header
            // The header's faint text (its count, `· N later`) is
            // drawn as soft over the tint, which the faint ink does not hold
            // 4.5:1 against in the dark appearance.
            style={colour ? ({ background: swatchTint(colour), '--color-ink-faint': 'var(--color-ink-soft)' } as React.CSSProperties) : undefined}
            // The handle, and a pointer gesture rather than the browser's own
            // drag-and-drop.
            //
            // **The browser's drag gives a frozen picture of the panel**, which is
            // the one thing this gesture must not do: the panels move as the
            // pointer does, so what is under the hand has to be the board itself.
            // It also drew the two gestures on this screen from one mechanism -
            // an item being filed onto a panel is a drag too - and every target
            // had to ask which of them was in the air. Items keep the browser's
            // drag; a panel is moved with the pointer, and the two can no longer
            // be mistaken for each other.
            onPointerDown={(event) => {
              // The primary button of a mouse only, the same guard `tabDrag.ts`
              // uses for the same reason: a right-click opens the panel's own
              // menu (`SurfaceMenu`, above), and a touch is what rests a finger to
              // open it too - a drag is absent on a touchscreen, so leaving a
              // touch press here would take the header's own `onPointerDown`
              // ahead of Radix's, in the one child-before-slot order `asChild`
              // composes them in, and its `preventDefault` would reach Radix's
              // long-press timer already told the gesture was spoken for.
              if (!onPickUp || event.button !== 0 || event.pointerType !== 'mouse') return;
              // Not on the header's own controls: pressing one must not carry
              // the panel off.
              if ((event.target as Element).closest?.('button, input, form')) return;
              // **And only for a press that really landed in this header.** A
              // chosen menu entry is drawn in a portal on the body, but a React
              // event bubbles through the component tree rather than the DOM
              // one - so choosing Delete arrives here, nowhere near the
              // header, and the `preventDefault` below took the press away from
              // the menu. The menu then sat open over a modal overlay with
              // nothing else on the page reachable. `contains` is what tells
              // the two apart; an Item's row asks the same question for the
              // same reason (`RowForm.tsx`, `wasOnTheRow`).
              if (!event.currentTarget.contains(event.target as Node)) return;
              // Otherwise the browser starts a text selection across whatever the
              // drag passes over.
              event.preventDefault();
              onPickUp(event.pointerId);
            }}
            // Reachable by keyboard whenever the menu might open from it, so the
            // browser's own menu key has a target to fire on - the same reason
            // a tab's own `Link` needs no such thing itself: it is focusable
            // already.
            //
            // The menu key that gives every other keyboard a way in does not
            // exist on macOS, and this header activates nothing on Enter the
            // way a tab's `Link` does - so without `opensOnKey` a keyboard-only
            // Mac user has no way to reach a panel's menu at all (found in
            // review). `role="group"` (below) is not a widget role, so a
            // screen reader's own activation gesture - VoiceOver's VO+Space,
            // which sends no `keydown` `opensOnKey` could read - needs
            // `opensOnActivate` to reach the same menu (found in review, on
            // the first fix).
            tabIndex={0}
            onKeyDown={opensOnKey(false)}
            onClick={opensOnActivate(false)}
            // A tab's own accessible name and role are its `Link`'s, free; a
            // header has neither on its own. The visible button below now
            // carries an `aria-label` of its own, but the header is still its
            // own independent way into the same menu - right-click and the
            // menu key both land here, not on the button - so it keeps a name
            // of its own too. `role="group"` is what makes saying so
            // legal: a bare header, nested in a section, computes to ARIA's
            // `generic` - the one role a name is prohibited on (WAI-ARIA 1.2
            // §5.2.8.6) - and `button` very nearly replaced it (found in
            // review), which fixes that only by pruning every child of
            // whatever carries it: the heading, the count and the read-only
            // word below would all have gone the same way the name was
            // dropped before. `group` names the header without hiding what is
            // inside it.
            role="group"
            aria-haspopup="menu"
            aria-label={`Actions for ${panel.name}`}
            // On the sheet rather than on the list: no fill, no rule under it, and
            // the space above it is what separates one panel from the one above.
            //
            // Drawn to the panel's own width rather than the screen's, because that
            // is what it has to fit in: three panels across a laptop's dashboard are
            // narrower than one panel on a phone, and a layout made for a wide screen
            // is squeezed rather than cut off - so the app's tightest headers are on
            // its widest screens.
            //
            // The margin closes with the count (below), at the same width and for
            // the same reason: a panel this narrow is spending real width on
            // padding alone, and it is spending it on its own name. It stops
            // matching the rows underneath there, which carry `pl-4` of their
            // own - a fair trade at a width where those rows are showing two
            // characters of a title.
            // `cursor-grab` because the header is the handle and nothing else says
            // so; `touch-none` is deliberately absent, so a finger still scrolls
            // the page and the drag stays the pointer gesture the menu's own
            // Move entries are the alternative to.
            //
            // The focus ring is drawn inward (a negative offset) rather than
            // the app's usual outward one: a control the width of its own row,
            // right at the panel's edge, would otherwise have the ring itself
            // clipped by the sheet around it.
            //
            // `group` so the button below can read *this* element's own
            // `data-state` - Radix writes that here, on the `ContextMenu.Trigger`,
            // never on the button (`SurfaceMenuButton`'s own doc comment).
            //
            // `relative` for that same button: it is positioned absolute
            // (below) rather than laid out in this flex row, which is what it
            // takes for the button not to change this element's own height
            // (found bisecting a real CI-only regression - see the button's
            // own comment).
            className={`group relative flex items-center gap-2 rounded-t-xl bg-card px-4 pt-3 pb-2 @max-[200px]:px-2 focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-accent ${
              !onPickUp ? '' : 'cursor-grab active:cursor-grabbing'
            }`}
          >
              <>
                <div
                  className={`flex min-w-0 flex-1 items-center gap-2 ${
                    switchesView
                      ? canSwitchCategories
                        ? addHere
                          ? 'pr-[352px] @max-[420px]:pr-[172px] @max-[200px]:pr-11'
                          : 'pr-[318px] @max-[420px]:pr-[140px] @max-[200px]:pr-11'
                        : addHere
                          ? 'pr-[172px] @max-[200px]:pr-11'
                          : 'pr-[140px] @max-[200px]:pr-11' : addHere ? 'pr-20 @max-[200px]:pr-11' : open ? 'pr-28' : 'pr-11'
                  } pointer-fine:not-group-hover/panel:not-group-focus-within:not-group-data-[state=open]:pr-0!`}
                >
                  {/* The same heading the Inbox's carries above it
                    (components/InboxPanel.tsx): in the ordinary case and the
                    strongest ink. Under a pointer the controls hide, so the name
                    has the whole header; the reserve on the box around it comes
                    back while they show, so they never sit over its letters. */}
                  <h3
                    className="min-w-0 truncate text-[15px] font-semibold text-ink-strong"
                    style={colour ? { color: swatchInk(colour) } : undefined}
                  >
                    {panel.name}
                  </h3>
                  {/* That this panel gathers rather than holds, and what it
                      gathers, in the one place somebody looking at the rows
                      would ask: hovering reads the conditions back as a
                      sentence, so the question does not have to be reopened to
                      find out what it says.

                      It stays at every width, where the count goes, for the
                      reason the read-only word does: nothing else on the panel
                      repeats it. */}
                  {shows && (
                    <span
                      role="img"
                      aria-label={`Shows ${shows.toLowerCase()}`}
                      title={shows}
                      className="shrink-0 text-ink-faint"
                    >
                      <svg width="12" height="12" viewBox="0 0 12 12" aria-hidden="true">
                        <path
                          d="M1 1.5h10L7.2 6.1v4.2L4.8 11V6.1z"
                          fill="none"
                          stroke="currentColor"
                          strokeWidth="1.2"
                          strokeLinejoin="round"
                        />
                      </svg>
                    </span>
                  )}
                  {/* That the rows go by a sort rather than the order somebody
                      dragged them into, which is also why a row cannot be dragged
                      to a new place here: hovering reads the sort back. Only
                      while sorted, and kept at every width for the funnel's
                      reason. */}
                  {sortedAs && (
                    <span
                      role="img"
                      aria-label={sortedAs}
                      title={sortedAs}
                      className="shrink-0 text-ink-faint"
                    >
                      <svg width="12" height="12" viewBox="0 0 12 12" aria-hidden="true">
                        <path
                          d="M3.5 1.5v9M1.5 8.5l2 2 2-2M7 2.5h4M7 5.5h3M7 8.5h2"
                          fill="none"
                          stroke="currentColor"
                          strokeWidth="1.2"
                          strokeLinecap="round"
                          strokeLinejoin="round"
                        />
                      </svg>
                    </span>
                  )}
                  {/* How much is on it, said the way the Inbox says it - until the
                    panel is too narrow to say both, and then this is the one
                    that goes: the count is the one thing the list underneath
                    already shows, where the name is this header's only word.

                    Two hundred pixels because that is roughly where it stops
                    paying for itself: the padding still takes some of it, and
                    the count another seventeen, so below this the name is being
                    truncated to make room for a number the list underneath
                    spells out. */}
                  {/* How much is on it, which a whiteboard or a Panel of a kind
                    this release cannot draw has no answer to: drawing a nought
                    beside its name would be reporting on something it is not. */}
                  {holdsRows && (
                    <span className="shrink-0 text-xs tabular-nums text-ink-faint @max-[200px]:hidden">
                      {items.length}
                    </span>
                  )}
                  {/* The way to the digest's own page in Settings, on the one Panel the digest files its stories on (issue 2447). It reads whole or
                      not at all: the name gives way while the controls show, and below the width where the controls' reserve shrinks it goes. */}
                  {openDigest && data?.digestPanelId === panel.id && (
                    <button
                      type="button"
                      onKeyDown={(event) => {
                        if (event.key === 'Enter' || event.key === ' ') event.stopPropagation();
                      }}
                      onClick={(event) => {
                        event.stopPropagation();
                        openDigest();
                      }}
                      className="shrink-0 whitespace-nowrap text-[13px] font-medium text-accent-deep hover:underline @max-[420px]:hidden"
                    >
                      Reading digest
                    </button>
                  )}
                  {/* What is set aside, quiet, and a way to show it. Only while hidden. */}
                  {holdsRows && later > 0 && !laterShown && (
                    <button
                      type="button"
                      onClick={() => setLaterShown(panel.id, true)}
                      className="shrink-0 text-xs tabular-nums text-ink-faint hover:text-ink @max-[200px]:hidden"
                    >
                      · {later} later
                    </button>
                  )}
                </div>
                {/* The button `SurfaceMenu`'s own doc comment explains: a
                    panel's header is also its drag handle, so right-click and
                    the menu key answer a target mostly asked to do something
                    else, and this is what a pointer or a touchscreen actually
                    reaches for.

                    **Positioned absolute, not laid out in the flex row.** It
                    used to be a flex sibling, which stretched the header from
                    36px to 56px to fit its own 36px - taller than the row's
                    own `min-height:160px` floor ever left room to notice by
                    eye, but tall enough to push every row below it down by
                    that much. `filing.test.ts`'s cross-panel drag walks read a
                    target row's centre and drop there; CI (never this file's
                    own local runs) put that centre inside the *next* panel's
                    header often enough to fail two of them four times running,
                    bisected on CI itself by removing the button, then by
                    keeping it but pinning the header back to 36px this way
                    (found in review of the PR this shipped in). The name and
                    count reserve the same 44px with `pr-11` on the div beside
                    this, so the button never sits over truncatable text. */}
                <SurfaceMenuButton
                  label={`Actions for ${panel.name}`}
                  className={`absolute top-1/2 right-2 -translate-y-1/2 ${SHOWN_UNDER_THE_POINTER} ${OVER_THE_TITLE}`}
                />
                {/* How the rows are grouped, two buttons beside the list/board control, as drawn under "D: Items on a Panel"
                    in "Reading digest" (issue 2444): *By date* and *By category*, the pressed one shown pressed, and pressing it
                    again turns grouping off. Only where the Panel is grouped or holds a category; the menu offers both always.
                    *By category* is greyed under Manual, which has no order to put the headings in, and says so on hover and,
                    where there is no hover, when tapped. Hidden where the header has no room, the menu keeping the choice. */}
                {switchesView && canSwitchCategories && (
                  <div
                    role="group"
                    aria-label="Group by"
                    className={`absolute top-1/2 ${addHere ? 'right-[168px]' : 'right-[132px]'} flex -translate-y-1/2 overflow-hidden rounded-md border border-shade/25 @max-[420px]:hidden ${SHOWN_UNDER_THE_POINTER} ${OVER_THE_TITLE}`}
                  >
                    {(['date', 'category'] as const).map((choice) => {
                      const pressed = grouping === choice;
                      const grey = choice === 'category' && needsASort !== null;
                      return (
                        <button
                          key={choice}
                          type="button"
                          aria-label={`Group ${panel.name} by ${choice}`}
                          aria-pressed={pressed}
                          aria-disabled={grey}
                          title={grey ? needsASort! : pressed ? `Stop grouping by ${choice}` : `Group by ${choice}`}
                          onKeyDown={(event) => {
                            if (event.key === 'Enter' || event.key === ' ') event.stopPropagation();
                          }}
                          onClick={(event) => {
                            event.stopPropagation();
                            if (grey) say(needsASort!);
                            else onGroup!(pressed ? 'none' : choice);
                          }}
                          className={`px-2 py-1 text-xs font-medium focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-accent ${
                            grey
                              ? 'cursor-not-allowed text-ink-faint opacity-50'
                              : pressed
                                ? 'bg-accent text-on-accent'
                                : 'text-ink-soft hover:bg-row-hover'
                          }`}
                        >
                          {choice === 'date' ? 'By date' : 'By category'}
                        </button>
                      );
                    })}
                  </div>
                )}
                {/* The list/board switch, saved on the Panel and the same on every
                    device ("Board view: a Panel can only be a list", issue 1896): beside the +, positioned the same way for
                    the same reason, and gone where the count goes. Its keys are
                    kept off the header, whose Enter and Space open the menu; the
                    menu's *Show as board* and *Show as board by due date* are the way in where it is hidden. */}
                {switchesView && (
                  <div
                    role="group"
                    aria-label="View"
                    className={`absolute top-1/2 ${addHere ? 'right-20' : 'right-11'} flex -translate-y-1/2 overflow-hidden rounded-md border border-shade/25 @max-[200px]:hidden ${SHOWN_UNDER_THE_POINTER} ${OVER_THE_TITLE}`}
                  >
                    {VIEWS.map((view) => (
                      <button
                        key={view}
                        type="button"
                        aria-label={`Show ${panel.name} as a ${VIEW_NAMES[view]}`}
                        title={`Show as ${VIEW_NAMES[view]}`}
                        aria-pressed={drawnAs === view}
                        onKeyDown={(event) => {
                          if (event.key === 'Enter' || event.key === ' ') event.stopPropagation();
                        }}
                        onClick={(event) => {
                          event.stopPropagation();
                          if (drawnAs !== view) switchTo(view);
                        }}
                        className={`px-1.5 py-1 focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-accent ${
                          drawnAs === view ? 'bg-accent text-on-accent' : 'text-ink-soft hover:bg-row-hover'
                        }`}
                      >
                        <svg width="14" height="14" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.5" aria-hidden="true">
                          {view === 'list' ? (
                            <path d="M3 4h10M3 8h10M3 12h10" />
                          ) : view === 'board' ? (
                            <>
                              <rect x="2" y="3" width="3.5" height="10" rx="1" />
                              <rect x="6.25" y="3" width="3.5" height="7" rx="1" />
                              <rect x="10.5" y="3" width="3.5" height="5" rx="1" />
                            </>
                          ) : (
                            <>
                              <rect x="2" y="3.5" width="12" height="10.5" rx="1.5" />
                              <path d="M2 6.5h12M5 2v3M11 2v3" />
                            </>
                          )}
                        </svg>
                      </button>
                    ))}
                  </div>
                )}
                {/* Beside the menu's button, and positioned the same way for the
                    same reason. It goes where the count goes, on a header too
                    narrow for both, and the menu's *Add an item…* stays. Its own keys are kept off the header, whose
                    Enter and Space open the menu. */}
                {/* Open, beside the menu's button and positioned the same way, in
                    the accent: the one thing to do with a whiteboard on a
                    Dashboard. Its keys are kept off the header, as the +'s are. */}
                {open && atADesk && (
                  // Fit in window: the whole board back in the Panel, which otherwise keeps where you left it.
                  <button
                    type="button"
                    title="Fit in window"
                    aria-label={`Fit ${panel.name} in its Panel`}
                    onKeyDown={(event) => {
                      if (event.key === 'Enter' || event.key === ' ') event.stopPropagation();
                    }}
                    onClick={(event) => {
                      event.stopPropagation();
                      window.dispatchEvent(new CustomEvent(FIT_BOARD_IN_PANEL, { detail: panel.id }));
                    }}
                    className={menuButtonClassName(`absolute top-1/2 right-[108px] -translate-y-1/2 @max-[200px]:hidden ${SHOWN_UNDER_THE_POINTER} ${OVER_THE_TITLE}`)}
                  >
                    <svg width="14" height="14" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.5" aria-hidden="true">
                      <path d="M2 5.5V2h3.5M10.5 2H14v3.5M14 10.5V14h-3.5M5.5 14H2v-3.5" />
                    </svg>
                  </button>
                )}
                {open && (
                  <button
                    type="button"
                    aria-label={`Open ${panel.name}`}
                    onKeyDown={(event) => {
                      if (event.key === 'Enter' || event.key === ' ') event.stopPropagation();
                    }}
                    onClick={(event) => {
                      event.stopPropagation();
                      open();
                    }}
                    className={`absolute top-1/2 right-11 -translate-y-1/2 rounded-md bg-accent px-3 py-1 text-xs font-semibold text-on-accent hover:opacity-90 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-accent ${SHOWN_UNDER_THE_POINTER}`}
                  >
                    Open
                  </button>
                )}
                {addHere && (
                  <button
                    type="button"
                    aria-label={`Add an item to ${panel.name}`}
                    onKeyDown={(event) => {
                      if (event.key === 'Enter' || event.key === ' ') event.stopPropagation();
                    }}
                    onClick={(event) => {
                      event.stopPropagation();
                      addHere();
                    }}
                    className={menuButtonClassName(`absolute top-1/2 right-11 -translate-y-1/2 text-lg leading-none @max-[200px]:hidden ${SHOWN_UNDER_THE_POINTER} ${OVER_THE_TITLE}`)}
                  >
                    <span aria-hidden="true">+</span>
                  </button>
                )}
              </>
          </header>
        </SurfaceMenu>
        {saying !== null && (
          <p role="status" className="px-4 pb-1 text-xs text-ink-soft @max-[200px]:px-2">
            {saying}
          </p>
        )}
      </div>

      {/* No padding of its own: a row carries its own, so a list inside a panel
          reads exactly as it does in the Inbox.

          The hollow in the sheet is here rather than on the panel, which is the
          whole of the treatment: the header sits up on the sheet and the list
          sits down in it, and a panel holding nothing is still a panel because
          the hollow is what draws it. */}
      {/* Hidden rather than unmounted, for what a panel keeps in its well: the
          scroll position and the pages of rows loaded. */}
      <div
        style={collapsed ? { display: 'none' } : undefined}
        data-panel-body=""
        data-drag-scroll={holdsRows ? 'panel' : undefined}
        className={`min-h-0 flex-1 rounded-b-xl ${open ? 'flex flex-col overflow-hidden' : 'overflow-auto'}`}
      >
        {open ? (
          // The picture answers no pointer of its own, so a wheel over it scrolls the Dashboard and the gesture that
          // opens it is the well's: a double-click from a mouse, a tap from a finger.
          atADesk ? (
            // At a desk the Panel holds the working board. A double-click on blank board space opens the full board.
            <div
              data-whiteboard-in-panel={panel.id}
              // Captured, since the board's own press handler ends the pick before this one would be heard.
              onPointerDownCapture={(event) => {
                if (!(event.target as Element).classList.contains('react-flow__pane')) {
                  pickedBeforeBlankPress.current = null;
                  return;
                }
                const pick = selectionNow(dashboardScope(panel.dashboardId));
                if (pick.picked.size > 0) pickedBeforeBlankPress.current = { pick, at: event.timeStamp };
              }}
              onDoubleClick={(event) => {
                // The pane holds the cards too, so only the pane itself is blank space.
                if (!(event.target as Element).classList.contains('react-flow__pane')) return;
                // Opening keeps the pick, as Open does, so the one the first click ended is put back first.
                const was = pickedBeforeBlankPress.current;
                pickedBeforeBlankPress.current = null;
                if (was && event.timeStamp - was.at < 1000) updateSelection(dashboardScope(panel.dashboardId), () => was.pick);
                open();
              }}
              className="relative min-h-[240px] flex-1"
            >
              <WhateverTheQuestionDoes>
                <Suspense fallback={null}>
                  <Whiteboard workspaceId={workspaceId} panelId={panel.id} dashboardId={panel.dashboardId} readOnly={false} inPanel />
                </Suspense>
              </WhateverTheQuestionDoes>
            </div>
          ) : (
          <div
            data-whiteboard-picture={panel.id}
            title="Double-click to open"
            onDoubleClick={open}
            onClick={(event) => {
              if (opensOnOnePress((event.nativeEvent as PointerEvent).pointerType)) open();
            }}
            className="relative min-h-[240px] flex-1 cursor-pointer select-none"
          >
            <WhateverTheQuestionDoes>
              <Suspense fallback={null}>
                <BoardPicture workspaceId={workspaceId} panelId={panel.id} dashboardId={panel.dashboardId} />
              </Suspense>
            </WhateverTheQuestionDoes>
          </div>
          )
        ) : !holdsRows ? null : byDue || board ? (
          <WhateverTheQuestionDoes fallback={list}>
            <Suspense fallback={list}>
              {byDue ? (
                <DueBoard panel={panel} workspaceId={workspaceId} rows={items} gathered={filter !== null} hidden={collapsed} />
              ) : (
                <StageBoard
                  panel={panel}
                  workspaceId={workspaceId}
                  rows={items}
                  sorted={(sortedAs !== null || dashboardFiltered) && filter === null}
                  categoryHeaded={headed}
                  dateHeaded={dated}
                  gathered={filter !== null}
                  hidden={collapsed}
                  contents={contents}
                />
              )}
            </Suspense>
          </WhateverTheQuestionDoes>
        ) : (
          list
        )}
      </div>
    </section>
  );
}
