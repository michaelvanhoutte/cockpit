import { describe, expect, it, vi } from 'vitest';
import { render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import type { SourceAccount } from '@cockpit/shared';
import SettingsWindow, { type SettingsKey } from '../../../src/components/SettingsWindow';

/**
 * F1: what Settings draws and how it switches. The content of each section is
 * the old window's own, and keeps its own tests (ManageConnections.test.tsx, ManageConnectedApps.test.tsx); that a person can
 * reach them is the browser walks in tests/e2e/connections.test.ts.
 */
const held = vi.hoisted(() => ({
  /** Whether the code of the MCP connections section has not arrived yet; the first case holds it. */
  mcpCodeHeld: true,
  releaseMcpCode: () => {},
  arrived: null as unknown as Promise<void>,
  accounts: {} as Record<string, unknown[]>,
  /** Whether a change is in flight, which keeps a window open until its answer is in. */
  pending: false,
  /** The Follow-ups number each Workspace's snapshot carries, where one does. */
  followUpDays: {} as Record<string, number>,
  /** Whether the server says the Reading digest is offered. */
  digestOffered: false,
  /** How many times the server was asked whether the Reading digest is offered. */
  offeredAsked: 0,
}));
held.arrived = new Promise<void>((resolve) => {
  held.releaseMcpCode = resolve;
});

vi.mock('../../../src/components/ManageConnectedApps', async (importOriginal) => {
  if (held.mcpCodeHeld) await held.arrived;
  return importOriginal();
});

vi.mock('../../../src/api/queries', () => ({
  useCommand: () => ({ mutate: () => undefined, isPending: held.pending, error: null, reset: () => undefined, variables: undefined }),
  useSendCommand: () => () => Promise.resolve({ ok: true, applied: true }),
  useCheckConnectionNow: () => ({ mutate: () => undefined, isPending: false }),
  whyNotDone: () => 'That did not reach the server. Try again.',
  refusalFrom: () => null,
  workspacesQuery: {
    queryKey: ['workspaces'],
    queryFn: () =>
      Promise.resolve({
        workspaces: [
          { id: 'ws-alpha', name: 'Alpha' },
          { id: 'ws-beta', name: 'Beta' },
        ],
      }),
  },
  snapshotQuery: (workspaceId: string) => ({
    queryKey: ['snapshot', workspaceId],
    queryFn: () => Promise.resolve({ items: [], followUpDays: held.followUpDays[workspaceId] }),
  }),
}));

vi.mock('../../../src/api/client', () => ({
  api: {
    v1: {
      digest: {
        offered: {
          $get: () => {
            held.offeredAsked += 1;
            return Promise.resolve(new Response(JSON.stringify({ offered: held.digestOffered })));
          },
        },
      },
      'connected-apps': { $get: () => Promise.resolve(new Response(JSON.stringify({ apps: [] }))) },
      workspaces: {
        ':workspaceId': {
          connections: {
            $get: ({ param }: { param: { workspaceId: string } }) =>
              Promise.resolve(
                new Response(JSON.stringify({ sourceAccounts: held.accounts[param.workspaceId] ?? [] })),
              ),
          },
        },
      },
    },
  },
  CommandRefused: class extends Error {},
  refusal: (what: string, status: number) => new Error(`${what} failed: ${status}`),
}));

vi.mock('../../../src/undo', () => ({ useUndo: () => () => undefined }));

const ANDROID_PHONE = { userAgentData: { mobile: true }, userAgent: 'Mozilla/5.0 (Linux; Android 14; Pixel 8) Chrome/126.0 Mobile Safari/537.36' };
const IPHONE = { userAgent: 'Mozilla/5.0 (iPhone; CPU iPhone OS 17_5 like Mac OS X) AppleWebKit/605.1.15' };
const COMPUTER = { userAgentData: { mobile: false }, userAgent: 'Mozilla/5.0 (X11; Linux x86_64) Chrome/126.0 Safari/537.36' };

const account = (id: string, connectorId: string, displayName: string): SourceAccount => ({
  id,
  connectorId,
  displayName,
  connectedAt: '2026-09-18T09:00:00.000Z',
  lastTestedAt: null,
  failingBecause: null,
  filesByName: false,
  dueInDays: null,
  granted: null,
  ownAlias: null,
});

function open(
  on: SettingsKey,
  extra: Partial<React.ComponentProps<typeof SettingsWindow>> = {},
) {
  return render(
    <QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>
      <SettingsWindow on={on} startsIn="ws-alpha" onClose={() => undefined} {...extra} />
    </QueryClientProvider>,
  );
}

const selected = () => [...document.querySelectorAll('[aria-current="true"]')].map((el) => el.textContent);
const entry = (name: string) => within(screen.getByRole('navigation', { name: 'Settings' })).getByRole('button', { name });

describe('Across the app', () => {
  describe('Settings lists Reading digest only where the server offers it, and never on a phone or to the guest', () => {
    it.each([
      { situation: 'offered', offered: true, extra: {}, listed: true, asks: true },
      { situation: 'not offered', offered: false, extra: {}, listed: false, asks: true },
      { situation: 'offered, on a phone', offered: true, extra: { onAPhone: true }, listed: false, asks: false },
      { situation: 'offered, to the guest', offered: true, extra: { guest: true }, listed: false, asks: false },
    ])('is listed or not when $situation', async ({ offered, extra, listed, asks }) => {
      held.digestOffered = offered;
      held.offeredAsked = 0;
      open('connections', extra);
      await screen.findByRole('heading', { name: 'Connections' });
      // Where it can be offered the question is asked, and the row waits for that; on a phone or for the guest it is never asked.
      if (asks) await waitFor(() => expect(held.offeredAsked).toBeGreaterThan(0));
      else expect(held.offeredAsked).toBe(0);

      await waitFor(() => {
        const nav = within(screen.getByRole('navigation', { name: 'Settings' }));
        // Right after Connections, whose mailboxes it reads, as drawn.
        const names = nav.getAllByRole('button').map((one) => one.textContent);
        expect(names.indexOf('Reading digest')).toBe(listed ? names.indexOf('Connections') + 1 : -1);
      });
      held.digestOffered = false;
    });
  });

  describe('Settings stays open while you switch section, even one whose content is still arriving', () => {
    it('keeps the window and waits on the section that has not arrived', async () => {
      const user = userEvent.setup();
      open('connections');
      await screen.findByRole('heading', { name: 'Connections' });

      await user.click(entry('MCP connections'));

      // The code of that section is held: the window is still there, the list
      // beside it still works, and the section says it is waiting.
      expect(screen.getByRole('dialog', { name: 'Settings' })).toBeVisible();
      expect(await screen.findByText('Loading…')).toBeVisible();
      await user.click(entry('Connections'));
      expect(await screen.findByRole('heading', { name: 'Connections' })).toBeVisible();

      held.mcpCodeHeld = false;
      held.releaseMcpCode();
    });

    it.each(['Connections', 'MCP connections'])('stays open on %s', async (name) => {
      const user = userEvent.setup();
      open('connections');
      await screen.findByRole('heading', { name: 'Connections' });

      await user.click(entry(name));

      expect(await screen.findByRole('heading', { name })).toBeVisible();
      expect(screen.getByRole('dialog', { name: 'Settings' })).toBeVisible();
    });
  });

  describe('Settings stays open while a change in a section is waiting for its answer', () => {
    it('ignores Escape until the answer is in', async () => {
      held.pending = true;
      const user = userEvent.setup();
      open('connections');
      await screen.findByRole('heading', { name: 'Connections' });

      await user.keyboard('{Escape}');

      expect(screen.getByRole('dialog', { name: 'Settings' })).toBeVisible();
      held.pending = false;
    });
  });

  describe('each section of Settings is headed by the name of its entry', () => {
    it.each(['Connections', 'MCP connections', 'Follow-ups', 'Appearance', 'Android widget'])('heads %s with its own name', async (name) => {
      const user = userEvent.setup();
      open('connections');
      await user.click(entry(name));

      const headings = await screen.findAllByRole('heading', { name });
      expect(headings).toHaveLength(1);
    });
  });

  describe('Settings opens on the section asked for, with only that one selected and focus on it', () => {
    it.each([
      { situation: 'from the profile menu', on: 'connections' as const, name: 'Connections' },
      { situation: 'to a section that no longer exists, which falls to the first', on: 'types' as SettingsKey, name: 'Appearance' },
      { situation: 'to Agent settings, which went with the routines and falls to the first', on: 'agents' as SettingsKey, name: 'Appearance' },
    ])('$situation selects and focuses $name and no other', async ({ on, name }) => {
      open(on);

      await waitFor(() => expect(entry(name)).toHaveFocus());
      expect(selected()).toEqual([name]);
    });

    const sectionsListed = () =>
      within(screen.getByRole('navigation', { name: 'Settings' }))
        .getAllByRole('button')
        .map((button) => button.textContent)
        .filter((name) => name !== 'Close');

    it.each([
      { situation: 'a desk', on: false, listed: ['Appearance', 'Connections', 'MCP connections', 'Follow-ups', 'Android widget'] },
      { situation: 'a phone', on: true, listed: ['Appearance', 'Connections', 'Android widget'] },
    ])('lists no Email to Cockpit, nor Types or Agent settings, on $situation', async ({ on, listed }) => {
      open('connections', { onAPhone: on });
      await screen.findByRole('heading', { name: 'Connections' });

      expect(sectionsListed()).toEqual(listed);
    });

    it.each([
      { situation: 'an Android phone', device: ANDROID_PHONE, listed: ['Appearance', 'Connections', 'Android widget'] },
      { situation: 'an iPhone, which has no such widget', device: IPHONE, listed: ['Appearance', 'Connections'] },
      {
        situation: 'a computer whose window is as narrow as a phone, since the device decides and not the width',
        device: COMPUTER,
        listed: ['Appearance', 'Connections', 'Android widget'],
      },
    ])('offers the Android widget last, to $situation', async ({ device, listed }) => {
      open('connections', { onAPhone: true, device });
      await screen.findByRole('heading', { name: 'Connections' });

      expect(sectionsListed()).toEqual(listed);
    });
  });

  describe('the Android widget section gives each device what it can use', () => {
    it('gives an Android phone Download to the newest release’s file, with no version in it, and the four steps', async () => {
      open('widget', { onAPhone: true, device: ANDROID_PHONE });

      const download = await screen.findByRole('link', { name: 'Download' });
      expect(download).toHaveAttribute('href', 'https://github.com/michaelvanhoutte/cockpit/releases/latest/download/cockpit-widget.apk');
      const steps = within(screen.getByRole('group', { name: 'Put it on your home screen' })).getAllByRole('listitem');
      expect(steps).toHaveLength(4);
      expect(screen.getByRole('img', { name: /showing a Panel named This week with three Items/ })).toBeVisible();
    });

    it('tells a computer to open Cockpit on the phone, with this Cockpit’s own address, and offers no Download or steps', async () => {
      open('widget', { device: COMPUTER });

      expect(await screen.findByText(/Open Cockpit on your Android phone to install it/)).toBeVisible();
      expect(screen.getByText(window.location.origin)).toBeVisible();
      expect(screen.queryByRole('link', { name: 'Download' })).toBeNull();
      expect(screen.queryByRole('group', { name: 'Put it on your home screen' })).toBeNull();
    });
  });

  describe('each section draws its areas in headed panels, and the controls in them are the ones it had', () => {
    it('draws Appearance’s choice in the Theme panel', async () => {
      const user = userEvent.setup();
      open('appearance');

      const panel = await screen.findByRole('group', { name: 'Theme' });
      await user.click(within(panel).getByRole('radio', { name: /^Dark/ }));

      expect(within(panel).getByRole('radio', { name: /^Dark/ })).toBeChecked();
    });

    it('draws the MCP address with its Copy in the Connect an app panel, and the apps in Connected apps', async () => {
      held.mcpCodeHeld = false;
      held.releaseMcpCode();
      open('mcp');

      const address = await screen.findByRole('group', { name: 'Connect an app' });
      expect(within(address).getAllByRole('button', { name: 'Copy' })[0]!).toBeVisible();
      expect(within(address).getByText(`${window.location.origin}/mcp`)).toBeVisible();
      const apps = screen.getByRole('group', { name: 'Connected apps' });
      expect(await within(apps).findByText('No connected apps')).toBeVisible();
    });

    it('draws Follow-ups’ number and its example in the How long to wait panel', async () => {
      open('followups');

      const panel = await screen.findByRole('group', { name: 'How long to wait' });
      expect(within(panel).getByRole('spinbutton', { name: 'Days after you set it' })).toHaveValue(3);
      expect(within(panel).getByText('Reply from Jan about the audit trail')).toBeVisible();
    });

    it('draws Connections’ picker in the Workspace panel’s header, and the connections of the workspace picked inside it', async () => {
      held.accounts = { 'ws-alpha': [account('a1', 'teams', 'Ada Teams')], 'ws-beta': [account('b1', 'teams', 'Bea Teams')] };
      const user = userEvent.setup();
      open('connections');

      const panel = await screen.findByRole('group', { name: 'Workspace' });
      expect(await within(panel).findByText('Ada Teams')).toBeVisible();
      await user.selectOptions(within(panel).getByRole('combobox', { name: 'Workspace' }), 'ws-beta');

      expect(await within(screen.getByRole('group', { name: 'Workspace' })).findByText('Bea Teams')).toBeVisible();
    });
  });

  describe('Follow-ups shows the account’s number with no Workspace open', () => {
    it('reads it off the first Workspace’s copy, as on the capture page', async () => {
      held.followUpDays = { 'ws-alpha': 7 };
      try {
        open('followups', { startsIn: undefined });

        const panel = await screen.findByRole('group', { name: 'How long to wait' });
        await waitFor(() =>
          expect(within(panel).getByRole('spinbutton', { name: 'Days after you set it' })).toHaveValue(7),
        );
      } finally {
        held.followUpDays = {};
      }
    });
  });

  describe('Connections are about one workspace at a time, starting with the open one', () => {
    it('lists the connections of the workspace picked, and no other', async () => {
      held.accounts = {
        'ws-alpha': [
          account('a1', 'teams', 'Ada Teams'),
          account('a3', 'gmail', 'ada@example.com'),
        ],
        'ws-beta': [account('b1', 'teams', 'Bea Teams')],
      };
      const user = userEvent.setup();
      open('connections');

      const picker = await screen.findByRole('combobox', { name: /Workspace/ });
      expect(picker).toHaveValue('ws-alpha');
      expect(await screen.findByText('Ada Teams')).toBeVisible();
      // Gmail sits beside Teams under Connections (issue 724).
      expect(screen.getByText('ada@example.com')).toBeVisible();

      await user.selectOptions(picker, 'ws-beta');
      expect(await screen.findByText('Bea Teams')).toBeVisible();
      expect(screen.queryByText('Ada Teams')).toBeNull();
    });

    it('still names the workspace when the account has only one', async () => {
      held.accounts = {};
      open('connections');
      const picker = await screen.findByRole('combobox', { name: /Workspace/ });
      expect(within(picker).getAllByRole('option').length).toBeGreaterThan(0);
    });
  });

  describe('coming back from Microsoft says how it went, for the workspace it was started from', () => {
    it.each([
      { situation: 'it connected', outcome: 'connected' as const, said: 'Connected.' },
      { situation: 'it was refused', outcome: 'refused' as const, said: /Nothing was stored/ },
    ])('$situation', async ({ outcome, said }) => {
      held.accounts = {};
      open('connections', { startsIn: 'ws-alpha', outcome: { workspaceId: 'ws-beta', outcome } });

      expect(await screen.findByText(said)).toBeVisible();
      expect(await screen.findByRole('combobox', { name: /Workspace/ })).toHaveValue('ws-beta');
    });
  });
});
