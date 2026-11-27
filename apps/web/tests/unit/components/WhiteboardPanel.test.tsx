import { afterEach, describe, expect, it, vi } from 'vitest';
import { fireEvent, render, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { NO_DASHBOARD_FILTER, dayOf, type Panel } from '@cockpit/shared';
import { PanelCard } from '../../../src/components/PanelCard';
import { dashboardScope, endSelection, pickAlone, pickedNow } from '../../../src/selection';
import { FIT_BOARD_IN_PANEL } from '../../../src/whiteboard/pictureOpens';
import { A_DESK, A_PHONE, onAScreen } from '../onAScreen';

/** Wider than a phone and narrower than the Inbox breakpoint, where a desk window used to take the phone's rule. */
const A_NARROW_DESK = 700;

const held = vi.hoisted(() => ({ navigate: vi.fn() }));

vi.mock('@tanstack/react-router', () => ({ useNavigate: () => held.navigate }));
// The board and the picture are the whiteboard's chunk, drawn with `@xyflow/react`; what they draw is the board's own, so they stand in here.
vi.mock('../../../src/whiteboard/Whiteboard', () => ({
  default: ({ panelId, inPanel }: { panelId: string; inPanel?: boolean }) => (
    <div data-testid="board" data-in-panel={String(inPanel === true)}>
      <div className="react-flow__pane" data-testid="pane" />
      <div className="react-flow__node" data-testid="card" />
      {panelId}
    </div>
  ),
  BoardPicture: ({ panelId }: { panelId: string }) => <div data-testid="picture">{panelId}</div>,
}));

/**
 * F1: a whiteboard Panel on its Dashboard ("Whiteboard Panels: the whiteboard
 * is a pane every Dashboard carries…", issue 1917): at a desk the live board,
 * worked in place ("Whiteboard Panel: on a Dashboard it is a still picture you
 * cannot pick, unpick or drop on like other Panels", issue 2031); in a window
 * narrower than the Inbox breakpoint or on a phone a picture of it. Either has
 * **Open** on its header and first in its menu, opened at its own address by
 * Open, a double-click on blank board space or on the picture, or a finger's
 * tap on the picture. What the board and the picture draw, and how a wheel or
 * a drag over them behaves, only a browser can show
 * (tests/e2e/whiteboard.test.ts, whiteboard-panel.test.ts).
 */

const PLAN: Panel = {
  id: 'p-plan',
  tenantId: 't',
  dashboardId: 'd-job',
  name: 'Plan',
  kind: 'whiteboard',
  format: 'plain',
  body: '',
  readOnly: false,
  neverPropose: false,
  filter: null,
  sort: null,
} as Panel;

/** A click as the browser fires it for the pointer that made it: a mouse's, or a finger's tap. */
function clicked(element: Element, pointerType: 'mouse' | 'touch') {
  const click = new MouseEvent('click', { bubbles: true, cancelable: true });
  Object.defineProperty(click, 'pointerType', { value: pointerType });
  fireEvent(element, click);
}

const OPENED = { to: '/w/$workspaceId/d/$dashboardId/whiteboard/$panelId', params: { workspaceId: 'ws', dashboardId: 'd-job', panelId: 'p-plan' } };

function showPlan(width: number) {
  onAScreen(width);
  held.navigate.mockReset();
  render(
    <PanelCard
      panel={PLAN}
      workspaceId="ws"
      items={[]}
      panelsInWorkspace={[PLAN]}
      dashboards={[]}
      onSettings={() => {}}
      onDelete={() => {}}
      canMoveToAnotherDashboard
      onMoveToAnotherDashboard={() => {}}
      onFilter={() => {}}
      contents={{
        items: [],
        filings: [],
        panelsInWorkspace: [PLAN],
        dashboards: [],
        filter: NO_DASHBOARD_FILTER,
        withAttachments: new Set(),
        withRun: new Set(),
        today: dayOf(new Date('2026-11-22T10:00:00.000Z')),
      }}
      lifted={false}
      onPickUp={null}
    />,
  );
  return { plan: screen.getByRole('region', { name: 'Plan' }), user: userEvent.setup() };
}

afterEach(() => {
  vi.unstubAllGlobals();
  endSelection();
});

describe('Whiteboard', () => {
  describe('a whiteboard Panel is the live board at a desk and a picture of it elsewhere, with Open on its header', () => {
    it('draws the board in its Panel with Fit in window and Open, and no picture, count, rows, + or view switch', async () => {
      const { plan } = showPlan(A_DESK);

      expect(await within(plan).findByTestId('board')).toHaveAttribute('data-in-panel', 'true');
      expect(within(plan).queryByTestId('picture')).toBeNull();
      expect(within(plan).getByRole('button', { name: 'Fit Plan in its Panel' })).toBeVisible();
      expect(within(plan).getByRole('button', { name: 'Open Plan' })).toBeVisible();
      expect(within(plan).queryByRole('list')).toBeNull();
      expect(within(plan).queryByText('0')).toBeNull();
      expect(within(plan).queryByRole('button', { name: 'Add an item to Plan' })).toBeNull();
      expect(within(plan).queryByRole('group', { name: 'View' })).toBeNull();
    });

    it.each([
      { situation: 'a window narrower than the Inbox breakpoint', width: A_NARROW_DESK },
      { situation: 'a phone', width: A_PHONE },
    ])('draws the picture and Open, and no board or Fit in window, in $situation', async ({ width }) => {
      const { plan } = showPlan(width);

      expect(await within(plan).findByTestId('picture')).toHaveTextContent('p-plan');
      expect(within(plan).queryByTestId('board')).toBeNull();
      expect(within(plan).queryByRole('button', { name: 'Fit Plan in its Panel' })).toBeNull();
      expect(within(plan).getByRole('button', { name: 'Open Plan' })).toBeVisible();
    });

    it('offers Open first in its menu, then what any Panel offers, and nothing about rows', async () => {
      const { plan, user } = showPlan(A_DESK);

      await user.click(within(plan).getByRole('button', { name: 'Actions for Plan' }));

      const offered = (await screen.findAllByRole('menuitem')).map((entry) => entry.textContent);
      expect(offered).toEqual(['Open', 'Settings…', 'Move to another dashboard', 'Delete']);
    });

    it('names its own Panel when Fit in window is pressed, and opens nothing', () => {
      const { plan } = showPlan(A_DESK);
      const heard = vi.fn();
      window.addEventListener(FIT_BOARD_IN_PANEL, heard);

      fireEvent.click(within(plan).getByRole('button', { name: 'Fit Plan in its Panel' }));
      window.removeEventListener(FIT_BOARD_IN_PANEL, heard);

      expect(heard).toHaveBeenCalledTimes(1);
      expect((heard.mock.calls[0]![0] as CustomEvent<string>).detail).toBe('p-plan');
      expect(held.navigate).not.toHaveBeenCalled();
    });
  });

  describe('Open, a double-click on blank board space or on the picture, or a finger’s tap on the picture opens it at its own address', () => {
    it.each([
      { situation: 'Open on its header', width: A_DESK, drawn: 'board', act: (plan: HTMLElement) => fireEvent.click(within(plan).getByRole('button', { name: 'Open Plan' })) },
      { situation: 'a double-click on blank board space at a desk', width: A_DESK, drawn: 'board', act: (plan: HTMLElement) => fireEvent.doubleClick(within(plan).getByTestId('pane')) },
      { situation: 'a double-click on the picture in a window narrower than the Inbox breakpoint', width: A_NARROW_DESK, drawn: 'picture', act: (plan: HTMLElement) => fireEvent.doubleClick(plan.querySelector('[data-whiteboard-picture]')!) },
      { situation: 'a tap on the picture on a phone', width: A_PHONE, drawn: 'picture', act: (plan: HTMLElement) => clicked(plan.querySelector('[data-whiteboard-picture]')!, 'touch') },
    ])('opens it from $situation', async ({ width, drawn, act }) => {
      const { plan } = showPlan(width);
      await within(plan).findByTestId(drawn);

      act(plan);

      expect(held.navigate).toHaveBeenCalledWith(OPENED);
    });

    it('puts back the pick a press on blank board space ended, so the board opens with it kept', async () => {
      const { plan } = showPlan(A_DESK);
      const pane = await within(plan).findByTestId('pane');
      pickAlone(dashboardScope('d-job'), 'item-1');

      // The board ends the pick as the press goes down, before the click and the double-click.
      fireEvent.pointerDown(pane);
      endSelection();
      fireEvent.doubleClick(pane);

      expect([...pickedNow(dashboardScope('d-job'))]).toEqual(['item-1']);
      expect(held.navigate).toHaveBeenCalledWith(OPENED);
    });

    it('puts back nothing for a double-click on blank board space that found nothing picked', async () => {
      const { plan } = showPlan(A_DESK);
      const pane = await within(plan).findByTestId('pane');

      fireEvent.pointerDown(pane);
      fireEvent.doubleClick(pane);

      expect(pickedNow(dashboardScope('d-job')).size).toBe(0);
      expect(held.navigate).toHaveBeenCalledWith(OPENED);
    });

    it('opens nothing from a double-click on a card of the board, which opens its Item', async () => {
      const { plan } = showPlan(A_DESK);

      fireEvent.doubleClick(await within(plan).findByTestId('card'));

      expect(held.navigate).not.toHaveBeenCalled();
    });

    it.each([
      { situation: 'a window narrower than the Inbox breakpoint', width: A_NARROW_DESK },
      { situation: 'a phone’s width, with a mouse', width: A_PHONE },
    ])('opens nothing from a single mouse click on the picture at $situation, which may be the start of a double-click', async ({ width }) => {
      const { plan } = showPlan(width);
      await within(plan).findByTestId('picture');

      clicked(plan.querySelector('[data-whiteboard-picture]')!, 'mouse');

      expect(held.navigate).not.toHaveBeenCalled();
    });
  });
});
