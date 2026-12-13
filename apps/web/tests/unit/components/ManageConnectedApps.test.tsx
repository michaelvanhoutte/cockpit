import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import type { ConnectedApp } from '@cockpit/shared';
import { changes } from '../../../src/api/changes';
import ManageConnectedApps from '../../../src/components/ManageConnectedApps';

/**
 * F1: what the window draws and what it sends. That an app really is cut off,
 * and that only your own are listed, are the server's rules, proved against
 * the real Worker in apps/api/tests/integration/http/connected-apps.test.ts;
 * that a person can find the window, copy the address and disconnect an app is
 * the browser walk in tests/e2e/connected-apps.test.ts; what a disconnect shows
 * while the server has yet to answer is
 * tests/unit/components/ConnectedAppsAtOnce.test.tsx.
 */
const held = vi.hoisted(() => ({
  apps: [] as unknown[],
  deleted: [] as string[],
}));

vi.mock('../../../src/api/client', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../../../src/api/client')>()),
  api: {
    v1: {
      'connected-apps': {
        $get: () => Promise.resolve(new Response(JSON.stringify({ apps: held.apps }))),
        ':appId': {
          $delete: ({ param }: { param: { appId: string } }) => {
            held.deleted.push(param.appId);
            held.apps = (held.apps as ConnectedApp[]).filter((app) => app.id !== param.appId);
            return Promise.resolve(new Response(JSON.stringify({ disconnected: true })));
          },
        },
      },
    },
  },
}));

const CLAUDE: ConnectedApp = {
  id: 'grant-claude',
  name: 'Claude',
  kind: 'captures',
  connectedAt: '2026-09-30T09:00:00.000Z',
  lastCapturedAt: '2026-10-01T08:00:00.000Z',
  lastReadAt: null,
};
const QUIET: ConnectedApp = {
  id: 'grant-quiet',
  name: 'Quiet app',
  kind: 'captures',
  connectedAt: '2026-09-30T10:00:00.000Z',
  lastCapturedAt: null,
  lastReadAt: null,
};
const WIDGET: ConnectedApp = {
  id: 'grant-widget',
  name: 'Cockpit widget',
  kind: 'reads-panels',
  connectedAt: '2026-10-02T10:00:00.000Z',
  lastCapturedAt: null,
  lastReadAt: '2026-10-23T09:30:00.000Z',
};
const NEW_WIDGET: ConnectedApp = { ...WIDGET, id: 'grant-new-widget', lastReadAt: null };

function showWindow() {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return render(
    <QueryClientProvider client={client}>
      <ManageConnectedApps open onClose={() => {}} />
    </QueryClientProvider>,
  );
}

beforeEach(() => {
  held.apps = [];
  held.deleted = [];
});

afterEach(() => {
  changes.forgetAnswered();
});

describe('MCP connections', () => {
  describe('the window lists the apps you allowed, and says so where there are none', () => {
    it('shows each app by its registered name, when it was connected and when it last captured', async () => {
      held.apps = [CLAUDE, QUIET];

      showWindow();

      const claude = (await screen.findByText('Claude')).closest('li')!;
      expect(within(claude).getByText(/Connected .* · last captured /)).toBeInTheDocument();
      const quiet = screen.getByText('Quiet app').closest('li')!;
      expect(within(quiet).getByText(/nothing captured yet/)).toBeInTheDocument();
    });

    it('says of an app allowed only to read your Panels that it reads them, and when it last read one', async () => {
      held.apps = [WIDGET, NEW_WIDGET];

      showWindow();

      const read = (await screen.findAllByText('Cockpit widget'))[0]!.closest('li')!;
      expect(within(read).getByText(/Connected .* · Reads your Panels · last read /)).toBeInTheDocument();
      const unread = screen.getAllByText('Cockpit widget')[1]!.closest('li')!;
      expect(within(unread).getByText(/Reads your Panels · nothing read yet/)).toBeInTheDocument();
      expect(screen.queryByText(/captured/)).toBeNull();
    });

    it('says no app is connected only once the answer has come back, and still shows the address', async () => {
      showWindow();

      expect(screen.queryByText('No connected apps')).toBeNull();
      expect(await screen.findByText('No connected apps')).toBeInTheDocument();
      expect(screen.getByText(`${window.location.origin}/mcp`)).toBeInTheDocument();
    });
  });

  describe('the window says what an app you allowed can do', () => {
    it('says it can capture items, read your items in every workspace, change them and dismiss them', async () => {
      showWindow();

      const said = await screen.findByText(/Apps you allowed into your Cockpit/);

      expect(said).toHaveTextContent('to capture items into it, read your items in every workspace, change them and dismiss them');
    });

    it('says it can read your whiteboards, add one and change what one holds, read how your Cockpit is arranged, make, rename, recolour and order Workspaces, and add, rename, order, delete and restore Dashboards and arrange their Sections, add, rename, move, colour, sort, place, set up, delete and restore Panels', async () => {
      showWindow();

      const said = await screen.findByText(/Apps you allowed into your Cockpit/);

      expect(said).toHaveTextContent('read your whiteboards, add one and change what one holds, read how your Cockpit is arranged, make, rename, recolour and order Workspaces, add, rename, order, delete and restore Dashboards and arrange their Sections, add, rename, move, colour, sort, place, set up, delete and restore Panels');
    });
  });

  describe('the Connect an app panel offers the address, the name and the description, each copied by its own Copy', () => {
    const DESCRIPTION =
      'Your list of things to follow up on, from mail, Teams and your own notes. Add to it, look things up, change or close them.';
    const copyButtons = async () => await screen.findAllByRole('button', { name: /^Copy/ });

    it('puts this environment’s /mcp address on the clipboard from the Copy beside the address', async () => {
      const user = userEvent.setup();
      showWindow();
      const written = vi.spyOn(navigator.clipboard, 'writeText');

      await user.click((await copyButtons())[0]!);

      expect(written).toHaveBeenCalledWith(`${window.location.origin}/mcp`);
      expect(screen.getByRole('button', { name: 'Copied' })).toBeInTheDocument();
    });

    it('puts Cockpit on the clipboard from the Copy beside the name, and only that button reads Copied', async () => {
      const user = userEvent.setup();
      showWindow();
      const written = vi.spyOn(navigator.clipboard, 'writeText');

      await user.click((await copyButtons())[1]!);

      expect(written).toHaveBeenCalledWith('Cockpit');
      expect(screen.getAllByRole('button', { name: 'Copied' })).toHaveLength(1);
      expect(screen.getAllByRole('button', { name: 'Copy' })).toHaveLength(2);
    });

    it('keeps each button’s Copied once another line is copied', async () => {
      const user = userEvent.setup();
      showWindow();

      await user.click((await copyButtons())[0]!);
      await user.click(screen.getAllByRole('button', { name: 'Copy' })[0]!);

      expect(screen.getAllByRole('button', { name: 'Copied' })).toHaveLength(2);
      expect(screen.getAllByRole('button', { name: 'Copy' })).toHaveLength(1);
    });

    it('puts the description word for word on the clipboard from the Copy beside the description', async () => {
      const user = userEvent.setup();
      showWindow();
      const written = vi.spyOn(navigator.clipboard, 'writeText');

      await user.click((await copyButtons())[2]!);

      expect(written).toHaveBeenCalledWith(DESCRIPTION);
    });

    it('shows all three lines and Download icon beside No connected apps', async () => {
      showWindow();

      expect(await screen.findByText('No connected apps')).toBeInTheDocument();
      expect(screen.getByText(`${window.location.origin}/mcp`)).toBeInTheDocument();
      expect(screen.getByText('Cockpit')).toBeInTheDocument();
      expect(screen.getByText(DESCRIPTION)).toBeInTheDocument();
      expect(screen.getByRole('link', { name: 'Download icon' })).toBeInTheDocument();
    });

    it('leaves the line on screen and its button reading Copy when the clipboard refuses', async () => {
      const user = userEvent.setup();
      showWindow();
      vi.spyOn(navigator.clipboard, 'writeText').mockRejectedValue(new Error('refused'));

      await user.click((await copyButtons())[1]!);

      expect(screen.getByText('Cockpit')).toBeInTheDocument();
      expect(screen.getAllByRole('button', { name: 'Copy' })).toHaveLength(3);
      expect(screen.queryByRole('button', { name: 'Copied' })).not.toBeInTheDocument();
    });

    it('is headed Connect an app and hinted to paste these into the app you want to connect', async () => {
      showWindow();

      expect(await screen.findByText('Connect an app')).toBeInTheDocument();
      expect(screen.getByText('Paste these into the app you want to connect.')).toBeInTheDocument();
    });

    it('has a Download icon link that points at the shipped PNG and downloads it', async () => {
      showWindow();

      const link = await screen.findByRole('link', { name: 'Download icon' });

      expect(link).toHaveAttribute('href', '/cockpit-icon.png');
      expect(link).toHaveAttribute('download');
    });
  });

  describe('disconnecting asks first, and sends nothing until it is answered yes', () => {
    it('keeps the app, and sends nothing, when the question is cancelled', async () => {
      held.apps = [CLAUDE];
      const user = userEvent.setup();
      showWindow();

      await user.click(await screen.findByRole('button', { name: 'Actions for Claude' }));
      await user.click(await screen.findByRole('menuitem', { name: 'Disconnect' }));
      expect(await screen.findByText(/The items it captured stay/)).toBeInTheDocument();
      await user.click(screen.getByRole('button', { name: 'Cancel' }));

      expect(held.deleted).toEqual([]);
      expect(screen.getByText('Claude')).toBeInTheDocument();
    });

    it('disconnects exactly that app and takes its row away', async () => {
      held.apps = [CLAUDE, QUIET];
      const user = userEvent.setup();
      showWindow();

      await user.click(await screen.findByRole('button', { name: 'Actions for Claude' }));
      await user.click(await screen.findByRole('menuitem', { name: 'Disconnect' }));
      await user.click(await screen.findByRole('button', { name: 'Yes, disconnect Claude' }));

      await waitFor(() => expect(screen.queryByText('Claude')).toBeNull());
      expect(held.deleted).toEqual(['grant-claude']);
      expect(screen.getByText('Quiet app')).toBeInTheDocument();
    });
  });
});
