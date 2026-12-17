import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { render } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { useContext } from 'react';
import type { AssistantAct } from '@cockpit/shared/assistant';
import { OpensFromCards } from '../../../src/assistant/Cards';
import AssistantHere from '../../../src/assistant/AssistantHere';
import type { Acting } from '../../../src/assistant/chat';
import { readDashboardFilter } from '../../../src/dashboardFilter';
import { browserStore } from '../../../src/lastVisited';
import { dashboardScope, pickedNow } from '../../../src/selection';

/**
 * What the screen does when the assistant asks it to take you somewhere, and how
 * the chat gets out of the way on a phone ("Assistant: its answers are only text
 * you then have to look up yourself: show Items as cards and counts as a chart,
 * and take you there", issue 2408). The router, the Item's form and the chat
 * itself are stubbed; that the Worker asks only what exists, and only the tab
 * that sent the message, is apps/api/tests/integration/http/assistant-takes-you.test.ts.
 */
let params: { workspaceId?: string; dashboardId?: string };
const navigate = vi.fn(() => Promise.resolve());
const open = vi.fn();
const close = vi.fn();

vi.mock('@tanstack/react-router', () => ({
  useParams: () => params,
  useNavigate: () => navigate,
}));
vi.mock('../../../src/api/useWorkspaces', () => ({ useWorkspaces: () => ({ data: { workspaces: [{ id: 'ws-home', name: 'Home' }] } }) }));
vi.mock('../../../src/itemForm', () => ({
  useOpenItem: () => open,
  useItemForm: () => ({ openItemId: undefined, close }),
}));
vi.mock('../../../src/api/queries', () => ({
  meQuery: { queryKey: ['me'] },
  snapshotQuery: (workspaceId: string) => ({
    queryKey: ['snapshot', workspaceId],
    queryFn: () => Promise.resolve({ dashboards: [{ id: 'dash-1', name: 'Day to day' }], filings: [{ itemId: 'i1', panelId: 'p1' }], panels: [{ id: 'p1', dashboardId: 'dash-2' }] }),
  }),
}));

let acting: Acting;
let opens: (itemId: string, workspaceId: string) => void;
vi.mock('../../../src/assistant/Assistant', () => ({
  Assistant: (props: { acting: Acting }) => {
    acting = props.acting;
    opens = useContext(OpensFromCards);
    return null;
  },
}));

const onClose = vi.fn();
function here(over: { onAPhone?: boolean } = {}) {
  render(
    <QueryClientProvider client={new QueryClient()}>
      <AssistantHere userId="u" userName="Michael" justOpened={false} onClose={onClose} {...over} />
    </QueryClientProvider>,
  );
}
const perform = (act: AssistantAct) => acting.perform(act);

beforeEach(() => {
  localStorage.clear();
  params = { workspaceId: 'ws-home', dashboardId: 'dash-1' };
  for (const spy of [navigate, open, close, onClose]) spy.mockClear();
});
afterEach(() => localStorage.clear());

describe('Assistant', () => {
  describe('it takes you where the Worker found it exists', () => {
    it('to a Dashboard, the Inbox and All items, and says it moved you', async () => {
      here();

      expect(await perform({ kind: 'go_to', workspaceId: 'ws-work', page: 'dashboard', dashboardId: 'dash-9' })).toBe(true);
      await perform({ kind: 'go_to', workspaceId: 'ws-work', page: 'inbox', dashboardId: null });
      await perform({ kind: 'go_to', workspaceId: 'ws-work', page: 'items', dashboardId: null });
      await perform({ kind: 'go_to', workspaceId: 'ws-work', page: 'workspace', dashboardId: null });

      expect((navigate.mock.calls as unknown as [{ to: string }][]).map(([call]) => call.to)).toEqual([
        '/w/$workspaceId/d/$dashboardId',
        '/w/$workspaceId/inbox',
        '/w/$workspaceId/items',
        '/w/$workspaceId',
      ]);
    });

    it('sets the filter of the open Dashboard where it is, and goes to another Dashboard first', async () => {
      here();
      const filter = { text: 'rent', statuses: ['to_do', 'nonsense'], priorities: ['high'], due: { window: 'week', orOverdue: true }, waiting: false };

      await perform({ kind: 'filter_dashboard', dashboardId: 'dash-1', workspaceId: 'ws-home', filter });
      expect(navigate).not.toHaveBeenCalled();
      expect(readDashboardFilter(browserStore(), 'dash-1')).toMatchObject({ text: 'rent', statuses: ['to_do'], priorities: ['high'], due: { window: 'week', orOverdue: true } });

      await perform({ kind: 'filter_dashboard', dashboardId: 'dash-2', workspaceId: 'ws-home', filter: { ...filter, text: '', statuses: [], priorities: [], due: null } });
      expect(navigate).toHaveBeenCalledTimes(1);
      expect(readDashboardFilter(browserStore(), 'dash-2')).toMatchObject({ text: '', statuses: [], due: null });
    });

    it('picks the rows on the Dashboard it names', async () => {
      here();

      await perform({ kind: 'pick_items', dashboardId: 'dash-1', workspaceId: 'ws-home', itemIds: ['i1', 'i2'] });

      expect([...pickedNow(dashboardScope('dash-1'))]).toEqual(['i1', 'i2']);
    });

    it('opens an Item where it is: in this Workspace at once, in another by going there with it open, and closes the open one', async () => {
      here();

      await perform({ kind: 'open_item', itemId: 'i1', workspaceId: 'ws-home' });
      expect(open).toHaveBeenCalledWith('i1');
      expect(navigate).not.toHaveBeenCalled();

      await perform({ kind: 'open_item', itemId: 'i9', workspaceId: 'ws-work' });
      expect(navigate).toHaveBeenCalledWith({ to: '/w/$workspaceId', params: { workspaceId: 'ws-work' }, search: { item: 'i9' } });

      expect(await perform({ kind: 'open_item', itemId: null, workspaceId: null })).toBe(false);
      expect(close).toHaveBeenCalledTimes(1);
    });

    it('shows an Item on the Dashboard its Panel is on, and nothing where it finds none', async () => {
      here();

      expect(await perform({ kind: 'show_on_dashboard', itemId: 'i1', workspaceId: 'ws-home' })).toBe(true);
      expect(navigate).toHaveBeenCalledWith({ to: '/w/$workspaceId/d/$dashboardId', params: { workspaceId: 'ws-home', dashboardId: 'dash-2' } });
      expect(await perform({ kind: 'show_on_dashboard', itemId: 'gone', workspaceId: 'ws-home' })).toBe(false);
    });
  });

  describe('on a phone the chat closes when it takes you somewhere', () => {
    it('once the answer that did has ended, so what it asks after the first move is done too', () => {
      here({ onAPhone: true });
      acting.afterMoving();
      expect(onClose).toHaveBeenCalledTimes(1);
    });

    it('at once for a card tapped, which opens its Item in the Workspace it is in', () => {
      here({ onAPhone: true });
      opens('i9', 'ws-work');
      expect(navigate).toHaveBeenCalledWith({ to: '/w/$workspaceId', params: { workspaceId: 'ws-work' }, search: { item: 'i9' } });
      expect(onClose).toHaveBeenCalledTimes(1);
    });

    it('and at a desk it stays, beside what it opened', () => {
      here();
      acting.afterMoving();
      opens('i1', 'ws-home');
      expect(open).toHaveBeenCalledWith('i1');
      expect(onClose).not.toHaveBeenCalled();
    });
  });
});
