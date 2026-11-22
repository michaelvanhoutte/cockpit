import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import type { Dashboard, Filing, Item, Layout, Panel, WorkspaceSnapshot } from '@cockpit/shared';
import { WhiteboardPage } from '../../../src/pages/WhiteboardPage';
import { setLaterShown } from '../../../src/laterItems';
import { A_DESK, A_PHONE, onAScreen } from '../onAScreen';

const held = vi.hoisted(() => ({
  navigate: vi.fn(),
  snapshot: undefined as unknown,
  board: vi.fn(),
}));

vi.mock('../../../src/router', () => ({
  whiteboardRoute: { useParams: () => ({ workspaceId: 'ws', dashboardId: 'd-job', panelId: 'p-plan' }) },
}));
vi.mock('@tanstack/react-router', () => ({
  useNavigate: () => held.navigate,
  Link: ({ children, to, params, ...rest }: { children: React.ReactNode; to: string; params: Record<string, string> }) => (
    <a href={to.replace(/\$(\w+)/g, (_, key: string) => params[key]!)} {...rest}>
      {children}
    </a>
  ),
}));
vi.mock('../../../src/api/useSnapshot', () => ({
  useSnapshot: () => ({ data: held.snapshot, isLoading: false, error: null, refetch: () => {} }),
}));
// The board is the whiteboard's chunk; what it is handed is what is proved here.
vi.mock('../../../src/whiteboard/Whiteboard', () => ({
  default: (props: Record<string, unknown>) => {
    held.board(props);
    return <div data-testid="board" />;
  },
}));
// What a row draws, and that it drags, is ItemList's own; the column is which Panels, in what order.
vi.mock('../../../src/components/ItemList', () => ({
  ItemList: ({ panelId, items }: { panelId: string; items: Item[] }) => (
    <ul aria-label={`Rows of ${panelId}`}>
      {items.map((item) => (
        <li key={item.id}>{item.title}</li>
      ))}
    </ul>
  ),
}));
vi.mock('../../../src/components/DashboardSelection', () => ({ DashboardSelection: () => null }));

/**
 * F1: a whiteboard Panel opened to draw ("Whiteboard Panels: the whiteboard is
 * a pane every Dashboard carries…", issue 1917): its bar, the column of the
 * Dashboard's Panels with rows in Layout order, the board handed its Panel, the
 * phone's look-only board, and the Dashboard it goes back to once a read finds
 * the Panel gone. Panning, dragging rows and Back are the browser walk's
 * (tests/e2e/whiteboard.test.ts).
 */

const panel = (id: string, name: string, kind: Panel['kind'], dashboardId = 'd-job'): Panel =>
  ({ id, tenantId: 't', dashboardId, name, kind, format: 'plain', body: '', readOnly: false, neverPropose: false, filter: null, sort: null }) as Panel;
const anItem = (id: string, title: string, dueDate: string | null = null) => ({ id, title, workspaceId: 'ws', completedAt: null, dueDate }) as unknown as Item;
/** A due date further out than 30 days whatever today is, so the Item is *later*. */
const MONTHS_OUT = '2999-01-01';

const JOB: Dashboard = { id: 'd-job', tenantId: 't', workspaceId: 'ws', name: 'Job search' } as Dashboard;
const PLAN = panel('p-plan', 'Plan', 'whiteboard');
const APPLICATIONS = panel('p-apps', 'Applications', 'items');
const CONTACTS = panel('p-contacts', 'Contacts', 'items');
const NOTES = panel('p-notes', 'Notes', 'text');
const IDEAS = panel('p-ideas', 'Ideas', 'whiteboard');

function aSnapshot(panels: Panel[], layouts: Layout[] = []): WorkspaceSnapshot {
  const filings: Filing[] = [
    { panelId: 'p-apps', itemId: 'acme', position: 0 },
    { panelId: 'p-apps', itemId: 'globex', position: 1 },
    { panelId: 'p-contacts', itemId: 'sam', position: 0 },
  ] as Filing[];
  return {
    workspace: { id: 'ws' },
    dashboards: [JOB],
    panels,
    layouts,
    items: [anItem('acme', 'Acme'), anItem('globex', 'Globex', MONTHS_OUT), anItem('sam', 'Sam')],
    filings,
    children: [],
    agentRuns: [],
    attachments: [],
  } as unknown as WorkspaceSnapshot;
}

beforeEach(() => {
  held.navigate.mockReset();
  held.board.mockReset();
});
afterEach(() => {
  vi.unstubAllGlobals();
  setLaterShown('p-apps', false);
});

describe('Whiteboard Panels', () => {
  describe('opened, the board fills the Dashboard beside a column of its Panels of items, under a bar of its own', () => {
    it('draws ← Job search, Plan and Close, and the board of Plan, to draw on', async () => {
      onAScreen(A_DESK);
      held.snapshot = aSnapshot([APPLICATIONS, PLAN]);
      render(<WhiteboardPage />);

      expect(await screen.findByTestId('board')).toBeInTheDocument();
      expect(screen.getByRole('link', { name: 'Back to Job search' })).toHaveAttribute('href', '/w/ws/d/d-job');
      expect(screen.getByRole('heading', { name: 'Plan' })).toBeVisible();
      expect(screen.getByRole('link', { name: 'Close' })).toHaveAttribute('href', '/w/ws/d/d-job');
      expect(held.board).toHaveBeenLastCalledWith(expect.objectContaining({ workspaceId: 'ws', dashboardId: 'd-job', panelId: 'p-plan', readOnly: false }));
    });

    it('lists the Panels of items in the order the Layout draws them, with their rows, and leaves text and whiteboards out', async () => {
      onAScreen(A_DESK);
      const layout = {
        id: 'l-job',
        tenantId: 't',
        dashboardId: 'd-job',
        rows: [
          { height: null, cells: [{ panelId: 'p-contacts', span: 6 }, { panelId: 'p-notes', span: 6 }] },
          { height: null, cells: [{ panelId: 'p-apps', span: 6 }, { panelId: 'p-plan', span: 3 }, { panelId: 'p-ideas', span: 3 }] },
        ],
      } as unknown as Layout;
      held.snapshot = aSnapshot([APPLICATIONS, CONTACTS, NOTES, PLAN, IDEAS], [layout]);
      render(<WhiteboardPage />);

      const column = await screen.findByRole('complementary', { name: 'Panels on Job search' });
      expect(within(column).getAllByRole('heading').map((one) => one.textContent)).toEqual(['Contacts', 'Applications']);
      expect(within(column).getByRole('list', { name: 'Rows of p-apps' })).toHaveTextContent('Acme');
    });

    it.each([
      { situation: 'leaves out an Item due months out while its Panel sets later Items aside on the Dashboard', shown: false, rows: 'Acme' },
      { situation: 'draws an Item due months out where its Panel shows its later Items on the Dashboard', shown: true, rows: 'AcmeGlobex' },
    ])('$situation', async ({ shown, rows }) => {
      onAScreen(A_DESK);
      setLaterShown('p-apps', shown);
      held.snapshot = aSnapshot([APPLICATIONS, PLAN]);
      render(<WhiteboardPage />);

      expect(await screen.findByRole('list', { name: 'Rows of p-apps' })).toHaveTextContent(new RegExp(`^${rows}$`));
    });

    it('shows a Panel’s later Items from its · 1 later in the column, as its header on the Dashboard does', async () => {
      const user = userEvent.setup();
      onAScreen(A_DESK);
      held.snapshot = aSnapshot([APPLICATIONS, PLAN]);
      render(<WhiteboardPage />);

      await user.click(await screen.findByRole('button', { name: '· 1 later' }));

      expect(screen.getByRole('list', { name: 'Rows of p-apps' })).toHaveTextContent(/^AcmeGlobex$/);
      expect(screen.queryByRole('button', { name: '· 1 later' })).toBeNull();
    });

    it('on a phone draws the board only to look at, with a back arrow and no column or Close', async () => {
      onAScreen(A_PHONE);
      held.snapshot = aSnapshot([APPLICATIONS, PLAN]);
      render(<WhiteboardPage />);

      await screen.findByTestId('board');
      expect(screen.getByRole('link', { name: 'Back' })).toHaveAttribute('href', '/w/ws/d/d-job');
      expect(screen.queryByRole('complementary')).toBeNull();
      expect(screen.queryByRole('link', { name: 'Close' })).toBeNull();
      expect(held.board).toHaveBeenLastCalledWith(expect.objectContaining({ readOnly: true }));
    });
  });

  describe('a whiteboard Panel gone from the read closes where it is open', () => {
    it.each([
      { situation: 'deleted', panels: [APPLICATIONS] },
      { situation: 'moved to another Dashboard', panels: [APPLICATIONS, panel('p-plan', 'Plan', 'whiteboard', 'd-other')] },
    ])('goes back to its Dashboard once it is $situation', async ({ panels }) => {
      onAScreen(A_DESK);
      held.snapshot = aSnapshot(panels);
      render(<WhiteboardPage />);

      await waitFor(() =>
        expect(held.navigate).toHaveBeenCalledWith({ to: '/w/$workspaceId/d/$dashboardId', params: { workspaceId: 'ws', dashboardId: 'd-job' }, replace: true }),
      );
      expect(held.board).not.toHaveBeenCalled();
    });
  });
});
