import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { render, screen } from '@testing-library/react';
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

vi.mock('@tanstack/react-router', () => ({
  Link: ({ children }: { children?: React.ReactNode }) => <a>{children}</a>,
  Outlet: () => <input aria-label="A field" />,
  useParams: () => ({}),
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
vi.mock('../../../src/assistant/AssistantHere', () => ({ default: () => <aside aria-label="Assistant">The chat</aside> }));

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
  user = { id: 'user-michael', name: 'Michael', role: 'user' };
});
afterEach(resetStanding);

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
    it('and Try again opens it once it can be fetched', async () => {
      stand({ found: true });
      render(<Unreachable userId="user-michael" userName="Michael" justOpened onClose={() => {}} />);
      expect(screen.getByRole('status')).toHaveTextContent('You are offline. The assistant needs a connection.');

      await userEvent.setup().click(screen.getByRole('button', { name: 'Try again' }));

      expect(await screen.findByText('The chat')).toBeVisible();
    });
  });
});
