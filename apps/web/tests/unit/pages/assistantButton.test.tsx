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
let params: { workspaceId?: string };

vi.mock('@tanstack/react-router', () => ({
  Link: ({ children }: { children?: React.ReactNode }) => <a>{children}</a>,
  Outlet: () => <input aria-label="A field" />,
  useParams: () => params,
  useNavigate: () => () => Promise.resolve(),
  useSearch: () => ({}),
  useRouterState: ({ select }: { select: (s: unknown) => unknown }) => select({ location: { pathname: '/' } }),
}));
vi.mock('../../../src/api/useServerEvents', () => ({ useServerEvents: () => undefined }));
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
