import { afterEach, describe, expect, it, vi } from 'vitest';
import { fireEvent, render, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { NO_DASHBOARD_FILTER, dayOf, type Panel } from '@cockpit/shared';
import { PanelCard } from '../../../src/components/PanelCard';
import { A_DESK, A_PHONE, onAScreen } from '../onAScreen';

/** Wider than a phone and narrower than the Inbox breakpoint, where a desk window used to take the phone's rule. */
const A_NARROW_DESK = 700;

const held = vi.hoisted(() => ({ navigate: vi.fn() }));

vi.mock('@tanstack/react-router', () => ({ useNavigate: () => held.navigate }));
// The picture is the whiteboard's chunk, drawn with `@xyflow/react`; what it draws is the board's own, so it stands in here.
vi.mock('../../../src/whiteboard/Whiteboard', () => ({
  default: () => null,
  BoardPicture: ({ panelId }: { panelId: string }) => <div data-testid="picture">{panelId}</div>,
}));

/**
 * F1: a whiteboard Panel on its Dashboard ("Whiteboard Panels: the whiteboard
 * is a pane every Dashboard carries…", issue 1917): drawn as a picture with
 * **Open** on its header and first in its menu, opened at its own address by
 * Open, a double-click from a mouse at any width or a tap from a finger. What the picture draws,
 * and that a wheel over it scrolls the Dashboard, only a browser can show
 * (tests/e2e/whiteboard.test.ts).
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

afterEach(() => vi.unstubAllGlobals());

describe('Whiteboard', () => {
  describe('a whiteboard Panel is drawn as a picture of its board, with Open on its header', () => {
    it('draws the picture and Open, and no count, rows, + or view switch', async () => {
      const { plan } = showPlan(A_DESK);

      expect(await within(plan).findByTestId('picture')).toHaveTextContent('p-plan');
      expect(within(plan).getByRole('button', { name: 'Open Plan' })).toBeVisible();
      expect(within(plan).queryByRole('list')).toBeNull();
      expect(within(plan).queryByText('0')).toBeNull();
      expect(within(plan).queryByRole('button', { name: 'Add an item to Plan' })).toBeNull();
      expect(within(plan).queryByRole('group', { name: 'View' })).toBeNull();
    });

    it('offers Open first in its menu, then what any Panel offers, and nothing about rows', async () => {
      const { plan, user } = showPlan(A_DESK);

      await user.click(within(plan).getByRole('button', { name: 'Actions for Plan' }));

      const offered = (await screen.findAllByRole('menuitem')).map((entry) => entry.textContent);
      expect(offered).toEqual(['Open', 'Settings…', 'Move to another dashboard', 'Delete']);
    });
  });

  describe('Open, a double-click from a mouse at any width, or a finger’s tap opens it at its own address', () => {
    it.each([
      { situation: 'Open on its header', width: A_DESK, act: (plan: HTMLElement) => fireEvent.click(within(plan).getByRole('button', { name: 'Open Plan' })) },
      { situation: 'a double-click on the picture at a desk', width: A_DESK, act: (plan: HTMLElement) => fireEvent.doubleClick(plan.querySelector('[data-whiteboard-picture]')!) },
      { situation: 'a double-click on the picture in a window narrower than the Inbox breakpoint', width: A_NARROW_DESK, act: (plan: HTMLElement) => fireEvent.doubleClick(plan.querySelector('[data-whiteboard-picture]')!) },
      { situation: 'a tap on the picture on a phone', width: A_PHONE, act: (plan: HTMLElement) => clicked(plan.querySelector('[data-whiteboard-picture]')!, 'touch') },
      { situation: 'a tap on the picture at a desk', width: A_DESK, act: (plan: HTMLElement) => clicked(plan.querySelector('[data-whiteboard-picture]')!, 'touch') },
    ])('opens it from $situation', ({ width, act }) => {
      const { plan } = showPlan(width);

      act(plan);

      expect(held.navigate).toHaveBeenCalledWith(OPENED);
    });

    it.each([
      { situation: 'a desk', width: A_DESK },
      { situation: 'a window narrower than the Inbox breakpoint', width: A_NARROW_DESK },
      { situation: 'a phone’s width, with a mouse', width: A_PHONE },
    ])('opens nothing from a single mouse click on the picture at $situation, which may be the start of a double-click', ({ width }) => {
      const { plan } = showPlan(width);

      clicked(plan.querySelector('[data-whiteboard-picture]')!, 'mouse');

      expect(held.navigate).not.toHaveBeenCalled();
    });
  });
});
