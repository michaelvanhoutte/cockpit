import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { GUEST_USER_ID } from '@cockpit/shared';
import Unreachable from '../../../src/assistant/Unreachable';
import { resetStanding, stand } from '../../../src/offline';
import { Layout } from '../../../src/pages/Layout';

/**
 * Where the assistant is opened from ("Assistant: Claude's own app can't see
 * where you are in Cockpit: ask from a chat beside the Dashboard and get an
 * answer about your Items", issue 2406): the header's ✦ and the A key. The shell
 * is drawn with the router, the stream, the queries and the chat itself stubbed;
 * the chat is tests/unit/assistant/Assistant.test.tsx.
 */
let user: { id: string; name: string; role: string };
let params: { workspaceId?: string; dashboardId?: string };

vi.mock('@tanstack/react-router', () => ({
  Link: ({ children }: { children?: React.ReactNode }) => <a>{children}</a>,
  Outlet: () => <input aria-label="A field" />,
  useParams: () => params,
  useNavigate: () => () => Promise.resolve(),
  useSearch: () => ({}),
  // Read by Go to panel to go back over the history entry its moves added.
  useRouter: () => ({ history: { back: () => undefined } }),
  useRouterState: ({ select }: { select: (s: unknown) => unknown }) => select({ location: { pathname: '/' } }),
}));
vi.mock('../../../src/api/useServerEvents', () => ({ useServerEvents: () => undefined }));
/** The Item the shell is told is docked open, none while the form is closed or centered. */
let dockedId: string | null = null;
vi.mock('../../../src/itemForm', async (original) => ({
  ...(await original<typeof import('../../../src/itemForm')>()),
  useDockedItem: () => ({ openId: dockedId, show: () => {} }),
}));
vi.mock('../../../src/api/queries', () => ({
  useCommand: () => ({ mutate: () => undefined, isPending: false, error: null, reset: () => undefined }),
  refusalFrom: () => null,
  useSendCommand: () => () => Promise.resolve({ ok: true, applied: true }),
  meQuery: { queryKey: ['me'], queryFn: () => Promise.resolve({ user }) },
  workspacesQuery: { queryKey: ['workspaces'], queryFn: () => Promise.resolve({ workspaces: [] }) },
  snapshotQuery: (workspaceId: string) => ({ queryKey: ['snapshot', workspaceId], queryFn: () => Promise.resolve({ items: [], dashboards: [] }) }),
}));
vi.mock('../../../src/components/InboxPanel', () => ({
  InboxPanel: () => null,
  useInboxCount: () => null,
  InboxHeading: ({ id }: { id?: string }) => <h2 id={id}>Inbox</h2>,
}));
vi.mock('../../../src/assistant/AssistantHere', () => ({ default: ({ justOpened }: { justOpened: boolean }) => (
    <aside aria-label="Assistant" data-takes-the-keyboard={justOpened}>
      The chat
    </aside>
  ),
}));

const shell = () =>
  render(
    <QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>
      <Layout />
    </QueryClientProvider>,
  );
const column = () => screen.queryByRole('complementary', { name: 'Assistant' });

beforeEach(() => {
  localStorage.clear();
  resetStanding();
  dockedId = null;
  params = {};
  user = { id: 'user-michael', name: 'Michael', role: 'user' };
});
afterEach(() => {
  vi.unstubAllGlobals();
  resetStanding();
});

describe('Assistant', () => {
  describe('✦ and A open and close the assistant, and it is found open again after a reload', () => {
    it('opens on ✦, stays over a reload, and closes on A', async () => {
      const person = userEvent.setup();
      const { unmount } = shell();
      await person.click(await screen.findByRole('button', { name: 'Assistant' }));
      expect(await screen.findByText('The chat')).toBeVisible();

      unmount();
      shell();
      expect(await screen.findByText('The chat')).toBeVisible();
      await person.keyboard('a');
      expect(column()).toBeNull();
    });

    it('leaves A alone while you type and with Ctrl held', async () => {
      const person = userEvent.setup();
      shell();
      await screen.findByRole('button', { name: 'Assistant' });

      await person.keyboard('{Control>}a{/Control}');
      await person.type(screen.getByRole('textbox', { name: 'A field' }), 'a');

      expect(column()).toBeNull();
    });
  });

  describe('beside the chat the Inbox leaves room for the Dashboard', () => {
    it('is held to half of what the chat leaves, and gets its width back when the chat closes', async () => {
      params = { workspaceId: 'ws' };
      vi.stubGlobal('matchMedia', (query: string) => ({ matches: query.includes('768'), addEventListener: () => {}, removeEventListener: () => {} }));
      localStorage.setItem('cockpit.inbox-width', '900');
      const person = userEvent.setup();
      shell();
      const inbox = () => screen.getByRole('complementary', { name: 'Inbox' });
      // jsdom's window is 1024 pixels wide, and 16 go to the handle between the two.
      await vi.waitFor(() => expect(inbox()).toHaveStyle({ width: '504px' }));

      await person.click(await screen.findByRole('button', { name: 'Assistant' }));
      expect(inbox()).toHaveStyle({ width: '312px' });

      await person.click(screen.getByRole('button', { name: 'Assistant' }));
      expect(inbox()).toHaveStyle({ width: '504px' });
    });
  });

  describe('Go to Panel folds to its strip while the assistant and a docked Item are both open, and is then as you left it', () => {
    const desk = () => vi.stubGlobal('matchMedia', (query: string) => ({ matches: query.includes('768'), addEventListener: () => {}, removeEventListener: () => {} }));
    const strip = () => screen.queryByRole('button', { name: 'Open Go to panel' });
    /** The column is shown while it can be hidden. */
    const list = () => screen.queryByRole('button', { name: 'Hide Go to panel' });
    /** The shell drawn once more, as it is when the form opens or closes. */
    const withTheItem = (view: ReturnType<typeof shell>, id: string | null) => {
      dockedId = id;
      view.rerender(
        <QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>
          <Layout />
        </QueryClientProvider>,
      );
    };
    beforeEach(() => {
      desk();
      params = { workspaceId: 'ws', dashboardId: 'dash' };
      localStorage.setItem('cockpit.assistant-open', '1');
      // Left open, which is not what an account that never chose has.
      localStorage.setItem('cockpit.panel-list-collapsed', '0');
    });

    it('is its strip beside both, opens by hand meanwhile, and is back as it was once the Item closes, still after a reload', async () => {
      const view = shell();
      await screen.findByText('The chat');
      expect(await screen.findByRole('button', { name: 'Hide Go to panel' })).toBeVisible();

      withTheItem(view, 'item-1');
      expect(await screen.findByRole('button', { name: 'Open Go to panel' })).toBeVisible();
      expect(list()).toBeNull();

      await userEvent.setup().click(strip()!);
      expect(list()).not.toBeNull();

      withTheItem(view, null);
      expect(list()).not.toBeNull();
      // Folding and opening it by hand wrote nothing for the device to remember.
      expect(localStorage.getItem('cockpit.panel-list-collapsed')).toBe('0');

      view.unmount();
      shell();
      expect(await screen.findByRole('button', { name: 'Hide Go to panel' })).toBeVisible();
    });

    it('folds again at the next Item opened after it was opened by hand and the Item closed', async () => {
      const view = shell();
      await screen.findByText('The chat');
      withTheItem(view, 'item-1');
      await userEvent.setup().click((await screen.findByRole('button', { name: 'Open Go to panel' })));
      withTheItem(view, null);
      withTheItem(view, 'item-2');
      expect(strip()).not.toBeNull();
      expect(list()).toBeNull();
    });

    it('leaves a column folded before folded after the Item closes', async () => {
      localStorage.setItem('cockpit.panel-list-collapsed', '1');
      const view = shell();
      await screen.findByText('The chat');
      expect(strip()).not.toBeNull();

      withTheItem(view, 'item-1');
      await userEvent.setup().click(strip()!);
      expect(list()).not.toBeNull();
      withTheItem(view, null);

      expect(strip()).not.toBeNull();
      expect(list()).toBeNull();
    });

    it('is as you left it with the Item centered, or with the assistant closed', async () => {
      const person = userEvent.setup();
      const view = shell();
      await screen.findByText('The chat');
      // A centered form reports no docked Item, so the column is as it was left.
      expect(await screen.findByRole('button', { name: 'Hide Go to panel' })).toBeVisible();

      withTheItem(view, 'item-1');
      expect(strip()).not.toBeNull();
      await person.click(screen.getByRole('button', { name: 'Assistant' }));
      expect(column()).toBeNull();

      expect(list()).not.toBeNull();
    });
  });

  describe('a guest has no assistant', () => {
    it('sees no ✦, and A opens nothing', async () => {
      user = { id: GUEST_USER_ID, name: 'Guest', role: 'user' };
      localStorage.setItem('cockpit.assistant-open', '1');
      shell();
      await screen.findByText('G', { selector: 'button' });

      await userEvent.setup().keyboard('a');

      expect(screen.queryByRole('button', { name: 'Assistant' })).toBeNull();
      expect(column()).toBeNull();
    });
  });

  describe('the chat is not kept on the device, so without a connection its column says so', () => {
    it('and opens it by itself once there is one, and at once the next time', async () => {
      const opened = () => render(<Unreachable userId="user-michael" userName="Michael" justOpened onClose={() => {}} />);
      stand({ found: true });
      const { unmount } = opened();
      expect(screen.getByRole('status')).toHaveTextContent('You are offline. The assistant needs a connection.');

      act(() => stand({ found: false }));
      // You may be typing elsewhere by now.
      expect(await screen.findByText('The chat')).toHaveAttribute('data-takes-the-keyboard', 'false');

      unmount();
      opened();
      expect(screen.getByText('The chat')).toHaveAttribute('data-takes-the-keyboard', 'true');
    });
  });
});
