import { beforeEach, describe, expect, it, vi } from 'vitest';
import { renderHook, waitFor } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import type { ReactNode } from 'react';
import type { Dashboard, Filing, Item, Layout, Panel, WorkspaceSnapshot } from '@cockpit/shared';
import { writeDashboardFilter } from '../../src/dashboardFilter';
import { dashboardsOf, useReach } from '../../src/panelReach';
import type { Asked, ReachDashboard } from '../../src/panelReach';
import type { PanelListEntry } from '../../src/panelList';
import { NO_DASHBOARD_FILTER } from '@cockpit/shared';

/** A Dashboard's Panels, without the Sections standing among them. */
const panelsOf = (one: ReachDashboard) => one.entries.filter((entry): entry is PanelListEntry => 'panelId' in entry);

/**
 * F1: what Go to panel lists beyond the Dashboard on screen. How the list
 * draws it and moves the screen is tests/unit/components/PanelList.test.tsx;
 * that the board counts the way this does is shared code (`itemsShownOn`),
 * proved against the board in tests/unit/components/PanelBoard.test.tsx.
 */

const asked = vi.hoisted(() => ({
  snapshots: vi.fn<(workspaceId: string) => Promise<unknown>>(),
}));

vi.mock('../../src/api/client', async () => {
  const actual = await vi.importActual<typeof import('../../src/api/client')>('../../src/api/client');
  return { ...actual, fetchSnapshot: asked.snapshots };
});

vi.mock('@tanstack/react-router', async () => {
  const actual = await vi.importActual<typeof import('@tanstack/react-router')>('@tanstack/react-router');
  return {
    ...actual,
    useParams: () => ({ workspaceId: 'work', dashboardId: 'today' }),
    useNavigate: () => vi.fn(),
    useRouter: () => ({ history: { back: vi.fn() } }),
  };
});

const dashboard = (id: string, name: string, workspaceId = 'work'): Dashboard => ({
  id,
  tenantId: 'tenant',
  workspaceId,
  name,
});

const panel = (id: string, name: string, dashboardId: string, over: Partial<Panel> = {}): Panel => ({
  id,
  tenantId: 'tenant',
  dashboardId,
  name,
  kind: 'items',
  neverPropose: false,
  filter: null,
  sort: null,
  columns: null,
  ...over,
});

const item = (id: string, title: string, over: Partial<Item> = {}): Item =>
  ({
    id,
    tenantId: 'tenant',
    workspaceId: 'work',
    title,
    description: null,
    nextAction: null,
    priority: null,
    dueDate: null,
    completedAt: null,
    deletedAt: null,
    startedAt: null,
    ...over,
  }) as Item;

const filed = (panelId: string, itemId: string, position = 0): Filing => ({ panelId, itemId, position });

function aSnapshot(over: Partial<WorkspaceSnapshot>): WorkspaceSnapshot {
  return {
    items: [],
    dashboards: [],
    panels: [],
    layouts: [],
    filings: [],
    attachments: [],
    agentRuns: [],
    ...over,
  } as unknown as WorkspaceSnapshot;
}

beforeEach(() => localStorage.clear());

describe('Dashboards', () => {
  describe('Go to panel lists each Panel as its Dashboard draws it, with the count its header shows', () => {
    const snapshot = aSnapshot({
      dashboards: [dashboard('today', 'Today'), dashboard('empty', 'Empty'), dashboard('research', 'Research')],
      panels: [
        panel('a', 'Alpha', 'today'),
        panel('b', 'Beta', 'today'),
        panel('notes', 'Notes', 'today'),
        panel('high', 'Urgent', 'today', {
          kind: 'filter',
          filter: { sets: [[[{ field: 'priority', values: ['high'] }]]], groupBy: 'none' },
        }),
        panel('papers', 'Papers', 'research'),
      ],
      items: [item('i1', 'Pay VAT', { priority: 'high' }), item('i2', 'Call back'), item('i3', 'Read')],
      filings: [filed('a', 'i1'), filed('a', 'i2', 1), filed('papers', 'i3')],
      layouts: [
        {
          id: 'layout',
          tenantId: 'tenant',
          dashboardId: 'today',
          rows: [
            { height: null, cells: [{ panelId: 'high', span: 12 }] },
            { height: null, cells: [{ panelId: 'b', span: 6 }, { panelId: 'a', span: 6 }] },
          ],
        } as Layout,
      ],
    });

    it('puts the Panels of an arranged Dashboard in the order its Layout draws them, and a never-arranged one in its own', () => {
      const lists = dashboardsOf(snapshot, localStorage);

      expect(lists.map((one) => [one.name, panelsOf(one).map((entry) => entry.title)])).toEqual([
        // `Notes` is on no row of the Layout, so it is drawn on a row of its own after them.
        ['Today', ['Urgent', 'Beta', 'Alpha', 'Notes']],
        ['Research', ['Papers']],
      ]);
    });

    it('stands each Section in its place among the Panels, hidden by a filter or not, and leaves out a Dashboard of Sections alone', () => {
      writeDashboardFilter(localStorage, 'today', { ...NO_DASHBOARD_FILTER, text: 'vat' });
      const title = (one: ReachDashboard['entries'][number]) => ('section' in one ? `# ${one.section}` : one.title);
      const withSections = {
        ...snapshot,
        layouts: [
          {
            id: 'layout',
            tenantId: 'tenant',
            dashboardId: 'today',
            rows: [
              { height: null, title: 'Now', cells: [] },
              { height: null, cells: [{ panelId: 'high', span: 12 }] },
              { height: null, title: 'Later', cells: [] },
              { height: null, cells: [{ panelId: 'b', span: 6 }, { panelId: 'a', span: 6 }] },
            ],
          } as Layout,
          { id: 'bare', tenantId: 'tenant', dashboardId: 'empty', rows: [{ height: null, title: 'Alone', cells: [] }] } as Layout,
        ],
      };

      const lists = dashboardsOf(withSections, localStorage);

      expect(lists.map((one) => [one.id, one.entries.map(title)])).toEqual([
        ['today', ['# Now', 'Urgent', '# Later', 'Beta', 'Alpha', 'Notes']],
        ['research', ['Papers']],
      ]);
    });

    it('counts a Panel of items and a Filter as their headers do', () => {
      const [today] = dashboardsOf(snapshot, localStorage);

      expect(Object.fromEntries(panelsOf(today!).map((entry) => [entry.title, entry.count]))).toEqual({
        Urgent: 1,
        Beta: 0,
        Alpha: 2,
        Notes: 0,
      });
    });

    it('leaves out a Dashboard with no Panels', () => {
      expect(dashboardsOf(snapshot, localStorage).map((one) => one.id)).not.toContain('empty');
    });

    it('marks a Panel hidden by its own Dashboard’s filter, and only on that Dashboard', () => {
      writeDashboardFilter(localStorage, 'today', { ...NO_DASHBOARD_FILTER, text: 'vat' });

      const [today, research] = dashboardsOf(snapshot, localStorage);

      expect(panelsOf(today!).map((entry) => [entry.title, entry.hidden])).toEqual([
        ['Urgent', false],
        ['Beta', true],
        ['Alpha', false],
        ['Notes', true],
      ]);
      expect(panelsOf(research!).every((entry) => !entry.hidden)).toBe(true);
    });

    it('counts what the Dashboard’s filter leaves, as the board does', () => {
      writeDashboardFilter(localStorage, 'today', { ...NO_DASHBOARD_FILTER, text: 'vat' });

      const [today] = dashboardsOf(snapshot, localStorage);

      expect(panelsOf(today!).find((entry) => entry.title === 'Alpha')?.count).toBe(1);
    });
  });

  describe('opening Go to panel asks for no read of the Workspace on screen, and other Workspaces are read only for All', () => {
    const workspaces = {
      workspaces: [
        { id: 'work', tenantId: 'tenant', name: 'Work', color: '#111111', bar: '', ground: '', header: '' },
        { id: 'home', tenantId: 'tenant', name: 'Home', color: '#222222', bar: '', ground: '', header: '' },
      ],
    };
    const snapshotOf = (workspaceId: string) =>
      aSnapshot({
        dashboards: [dashboard('d-' + workspaceId, workspaceId, workspaceId)],
        panels: [panel('p-' + workspaceId, 'A Panel', 'd-' + workspaceId)],
      });

    /** `held` is the Workspace on screen's copy, `stale` whether it was read long ago (past 15 seconds a read would revalidate it). */
    function reaching(initial: Asked, held = true, stale = false) {
      const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
      client.setQueryData(['workspaces'], workspaces);
      if (held) client.setQueryData(['snapshot', 'work'], snapshotOf('work'), stale ? { updatedAt: 1 } : {});
      const wrapper = ({ children }: { children: ReactNode }) => (
        <QueryClientProvider client={client}>{children}</QueryClientProvider>
      );
      return renderHook(({ scope }: { scope: Asked }) => useReach(scope, () => undefined), {
        wrapper,
        initialProps: { scope: initial },
      });
    }

    beforeEach(() => {
      asked.snapshots.mockReset();
      asked.snapshots.mockImplementation((workspaceId) => Promise.resolve(snapshotOf(workspaceId)));
    });

    it('draws the Workspace on screen from the held copy and sends no request, though the copy was read long ago', () => {
      const { result } = reaching('workspace', true, true);

      expect(asked.snapshots).not.toHaveBeenCalled();
      expect(result.current.workspaces.map((one) => [one.id, one.state, one.dashboardCount])).toEqual([
        ['work', 'ready', 1],
        ['home', 'loading', 0],
      ]);
      expect(result.current.workspaces[0]!.dashboards.map((one) => one.name)).toEqual(['work']);
    });

    it('works out no Panels while the column lists none, hidden or finding an Item', () => {
      const { result } = reaching('none');

      expect(asked.snapshots).not.toHaveBeenCalled();
      expect(result.current.workspaces[0]!.state).toBe('ready');
      expect(result.current.workspaces[0]!.dashboards).toEqual([]);
      expect(result.current.snapshot).toBeDefined();
    });

    it('lists the Panels of the Workspace on screen once its copy loads, having asked for nothing before', async () => {
      const { result } = reaching('workspace', false);
      expect(result.current.workspaces[0]!.state).toBe('loading');
      expect(asked.snapshots).not.toHaveBeenCalled();
    });

    it('reads every other Workspace, and not the one on screen, when All is chosen', async () => {
      const { result, rerender } = reaching('workspace', true, true);

      rerender({ scope: 'all' });
      await waitFor(() => expect(result.current.workspaces[1]!.state).toBe('ready'));
      expect(asked.snapshots.mock.calls.map(([id]) => id)).toEqual(['home']);
      expect(result.current.workspaces[1]!.dashboards.map((one) => one.name)).toEqual(['home']);
    });

    it('reports a Workspace still being read as loading', async () => {
      asked.snapshots.mockImplementation(() => new Promise(() => undefined));
      const { result } = reaching('all');
      await waitFor(() => expect(asked.snapshots).toHaveBeenCalled());
      expect(result.current.workspaces.map((one) => one.state)).toEqual(['ready', 'loading']);
    });

    it('reports a Workspace that failed to load as failed', async () => {
      asked.snapshots.mockRejectedValue(new Error('offline'));
      const { result } = reaching('all');

      await waitFor(() => expect(result.current.workspaces[1]!.state).toBe('failed'));
      expect(result.current.workspaces[0]!.state).toBe('ready');
    });
  });
});
