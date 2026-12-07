import 'fake-indexeddb/auto';
import { StrictMode, useState } from 'react';
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { NameQuestion } from '../../../src/components/NameQuestion';
import { saveReadsAsTheyAnswer } from '../../../src/persistence';
import { createDeviceStore, entries } from '../../../src/onDeviceStore';
import { WHEN_TO_MAKE_ONE } from '../../../src/whatThingsAre';
import { useSendCommand } from '../../../src/api/queries';
import { fetchSnapshot, sendCommand } from '../../../src/api/client';
import { A_DESK, onAScreen } from '../onAScreen';
import { aWorkspace, anItem } from '../support/savedReads';

/**
 * F1: *Show me* as a person meets it, drawn by the real Inbox and Panels. That
 * the example is the same whatever the account holds is
 * tests/unit/showMe/exampleCockpit.test.ts; the claims here are the window
 * stepping aside and coming back, the steps lighting what they talk about, the
 * tabs doing what the real ones do, and the example leaving nothing behind.
 *
 * The ring's place is asked of a stubbed layout (jsdom lays nothing out): each
 * part of the example has a box of its own, so what is ringed is which boxes
 * the ring covers.
 */

vi.mock('../../../src/api/queries', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../../../src/api/queries')>()),
  useSendCommand: vi.fn(),
}));

vi.mock('../../../src/api/client', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../../../src/api/client')>()),
  fetchSnapshot: vi.fn(),
  sendCommand: vi.fn(),
}));

// A Panel's find-in-Panels list reads where it is, which the example does not: it is drawn outside any route.
vi.mock('@tanstack/react-router', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@tanstack/react-router')>()),
  useParams: () => ({}),
  useRouter: () => ({ history: { back: vi.fn() } }),
  useNavigate: () => vi.fn(),
}));

// A whiteboard's picture is a browser's to draw; the example holds none.
vi.mock('../../../src/whiteboard/Whiteboard', () => ({ default: () => null, BoardPicture: () => null }));

const BOXES: Record<string, { top: number; left: number; width: number; height: number }> = {
  workspaces: { top: 10, left: 100, width: 180, height: 30 },
  dashboards: { top: 50, left: 300, width: 400, height: 30 },
  inbox: { top: 100, left: 16, width: 256, height: 500 },
  panels: { top: 100, left: 300, width: 900, height: 500 },
};

const sent = vi.fn();

// The example is its own chunk; its first load would otherwise be timed as part of the first case that opens it.
beforeAll(async () => {
  await import('../../../src/components/ShowMeExample');
});

beforeEach(() => {
  onAScreen(A_DESK);
  vi.mocked(useSendCommand).mockReturnValue(sent as never);
  vi.stubGlobal('fetch', vi.fn());
  vi.spyOn(Element.prototype, 'getBoundingClientRect').mockImplementation(function (this: Element) {
    const box = BOXES[(this as HTMLElement).dataset['exampleLit'] ?? ''] ?? { top: 0, left: 0, width: 0, height: 0 };
    return { ...box, right: box.left + box.width, bottom: box.top + box.height, x: box.left, y: box.top, toJSON: () => ({}) };
  });
});

afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  sent.mockReset();
  vi.mocked(fetchSnapshot).mockReset();
  vi.mocked(sendCommand).mockReset();
});

/** A naming window as the `+` controls hold it: the name is the caller's, so it survives the window stepping aside. */
function Naming({ level }: { level?: 'workspace' | 'dashboard' | 'panel' }) {
  const [name, setName] = useState('');
  return (
    <NameQuestion
      open
      question="What is the new thing called?"
      explains={level ? WHEN_TO_MAKE_ONE[level] : 'A title across the dashboard.'}
      {...(level ? { showMe: level } : {})}
      fieldLabel="Name of the new thing"
      placeholder="Something…"
      submitLabel="Add"
      name={name}
      onNameChange={setName}
      onSubmit={vi.fn()}
      onCancel={vi.fn()}
    />
  );
}

/** The app's own client, saving what it reads as it would on a device. */
function inTheApp(level?: 'workspace' | 'dashboard' | 'panel', client = new QueryClient()) {
  const stop = saveReadsAsTheyAnswer(client);
  render(
    // Strict, as the app is drawn in development: its effects run, stop and run again, and the example must survive that.
    <StrictMode>
      <QueryClientProvider client={client}>
        <Naming {...(level ? { level } : {})} />
      </QueryClientProvider>
    </StrictMode>,
  );
  return { client, stop, user: userEvent.setup() };
}

const example = () => screen.findByRole('dialog', { name: /^What a .* is$/ });
const ring = () => document.querySelector<HTMLElement>('[data-example-ring]')!;
const box = (element: HTMLElement) => ({
  top: parseFloat(element.style.top),
  left: parseFloat(element.style.left),
  right: parseFloat(element.style.left) + parseFloat(element.style.width),
  bottom: parseFloat(element.style.top) + parseFloat(element.style.height),
});
/** Whether the ring takes in the whole of one of the example's parts, with a few pixels to spare. */
const rings = (part: keyof typeof BOXES) => {
  const lit = box(ring());
  const one = BOXES[part]!;
  return lit.top <= one.top && lit.left <= one.left && lit.right >= one.left + one.width && lit.bottom >= one.top + one.height;
};

describe('Onboarding', () => {
  describe('each + window that makes a Workspace, a Dashboard or a Panel offers Show me, and no other naming window does', () => {
    it.each([
      { situation: '+ Workspace', level: 'workspace' as const, button: 'Show me what a Workspace is' },
      { situation: '+ Dashboard', level: 'dashboard' as const, button: 'Show me what a Dashboard is' },
      { situation: '+ Panel', level: 'panel' as const, button: 'Show me what a Panel is' },
    ])('$situation says when to make one and offers the example', ({ level, button }) => {
      inTheApp(level);

      expect(screen.getByRole('dialog')).toHaveAccessibleDescription(WHEN_TO_MAKE_ONE[level]);
      expect(screen.getByRole('button', { name: new RegExp(button) })).toBeVisible();
    });

    it('offers none where a Section is made, or something is renamed', () => {
      inTheApp();

      expect(screen.getByRole('dialog')).toHaveAccessibleDescription('A title across the dashboard.');
      expect(screen.queryByRole('button', { name: /Show me/ })).not.toBeInTheDocument();
    });
  });

  describe('Show me steps aside from the window and returns to it as it was', () => {
    it.each([
      { situation: 'Escape', leave: (user: ReturnType<typeof userEvent.setup>) => user.keyboard('{Escape}') },
      {
        situation: 'going through to Back to naming',
        leave: async (user: ReturnType<typeof userEvent.setup>) => {
          await user.click(screen.getByRole('button', { name: 'Next' }));
          await user.click(screen.getByRole('button', { name: 'Next' }));
          await user.click(screen.getByRole('button', { name: 'Back to naming' }));
        },
      },
    ])('after $situation, the window is there and the name is still typed', async ({ leave }) => {
      const { user } = inTheApp('dashboard');
      await user.type(screen.getByLabelText('Name of the new thing'), 'Allotment');

      await user.click(screen.getByRole('button', { name: /Show me what a Dashboard is/ }));
      await example();
      expect(screen.queryByLabelText('Name of the new thing')).not.toBeInTheDocument();
      await leave(user);

      await waitFor(() => expect(screen.queryByRole('dialog', { name: /^What a/ })).not.toBeInTheDocument());
      expect(screen.getByLabelText('Name of the new thing')).toHaveValue('Allotment');
    });

    it.each([
      { situation: 'a Workspace', level: 'workspace' as const, marked: 'Workspaces' },
      { situation: 'a Dashboard', level: 'dashboard' as const, marked: 'Dashboards' },
      { situation: 'a Panel', level: 'panel' as const, marked: 'Panels' },
    ])('marks only the step for what is being made when adding $situation', async ({ level, marked }) => {
      const { user } = inTheApp(level);
      await user.click(screen.getByRole('button', { name: /Show me what a/ }));
      const screenOf = within(await example());

      const titles = ['Workspaces', 'Dashboards', 'Panels'];
      for (const title of titles) {
        expect(screenOf.getByText(title, { selector: 'div' })).toBeVisible();
        expect(screenOf.queryAllByText('you are adding one').length).toBe(title === marked ? 1 : 0);
        if (title !== 'Panels') await user.keyboard('{ArrowRight}');
      }
    });
  });

  describe('each step lights what it talks about', () => {
    it('lights the two Workspace tabs for Workspaces, the Dashboard tabs and Panels but not the Inbox for Dashboards, and the Panels for Panels', async () => {
      const { user } = inTheApp('workspace');
      await user.click(screen.getByRole('button', { name: /Show me what a/ }));
      await example();

      expect(ring()).toHaveAttribute('data-example-ring', 'workspace');
      expect(rings('workspaces')).toBe(true);
      expect(rings('dashboards')).toBe(false);
      expect(rings('panels')).toBe(false);

      await user.keyboard('{ArrowRight}');
      expect(ring()).toHaveAttribute('data-example-ring', 'dashboard');
      expect(rings('dashboards')).toBe(true);
      expect(rings('panels')).toBe(true);
      expect(rings('inbox')).toBe(false);
      expect(rings('workspaces')).toBe(false);

      await user.keyboard('{ArrowRight}');
      expect(ring()).toHaveAttribute('data-example-ring', 'panel');
      expect(rings('panels')).toBe(true);
      expect(rings('dashboards')).toBe(false);
    });
  });

  describe('in the example, a Workspace tab changes everything below it and a Dashboard tab only the Panels', () => {
    const inbox = () => document.querySelector('[data-example-lit="inbox"]') as HTMLElement;
    const panels = () => document.querySelector('[data-example-lit="panels"]') as HTMLElement;

    it('shows Work’s Inbox and Panels once Work is clicked', async () => {
      const { user } = inTheApp('workspace');
      await user.click(screen.getByRole('button', { name: /Show me what a/ }));
      await example();
      await user.click(document.querySelector('[data-example-workspace="Private"]')!);
      expect(await within(inbox()).findByText('Who drives on Saturday?')).toBeInTheDocument();

      await user.click(document.querySelector('[data-example-workspace="Work"]')!);

      expect(await within(inbox()).findByText('Steering committee moved to Thursday')).toBeInTheDocument();
      expect(within(inbox()).queryByText('Who drives on Saturday?')).not.toBeInTheDocument();
      expect(document.querySelector('[data-example-dashboard="Project Falcon"]')).toBeVisible();
      expect(document.querySelector('[data-example-dashboard="Hiring"]')).toBeVisible();
      expect(document.querySelector('[data-example-dashboard="Podcast"]')).not.toBeInTheDocument();
      expect(await within(panels()).findByText('Waiting on others')).toBeInTheDocument();
    });

    it('opens each Workspace on the Dashboard it was last on', async () => {
      const { user } = inTheApp('workspace');
      await user.click(screen.getByRole('button', { name: /Show me what a/ }));
      await example();
      const dashboard = (name: string) => document.querySelector(`[data-example-dashboard="${name}"]`) as HTMLElement;

      await user.click(document.querySelector('[data-example-workspace="Private"]')!);
      await user.click(dashboard('Podcast'));
      await user.click(document.querySelector('[data-example-workspace="Work"]')!);
      await user.click(document.querySelector('[data-example-workspace="Private"]')!);

      expect(dashboard('Podcast')).toHaveAttribute('aria-pressed', 'true');
      expect(await within(panels()).findByText('Guests')).toBeInTheDocument();
    });

    it('changes only the Panels when a Dashboard tab is clicked', async () => {
      const { user } = inTheApp('dashboard');
      await user.click(screen.getByRole('button', { name: /Show me what a/ }));
      await example();
      await user.click(document.querySelector('[data-example-workspace="Private"]')!);
      const before = inbox().textContent;

      await user.click(document.querySelector('[data-example-dashboard="Volleyball club"]')!);

      expect(await within(panels()).findByText('Matches')).toBeInTheDocument();
      expect(inbox().textContent).toBe(before);
    });

    it('opens the podcast on the Panels step, with the episode with Sarah in Guests and in Locations', async () => {
      const { user } = inTheApp('panel');
      await user.click(screen.getByRole('button', { name: /Show me what a/ }));
      await example();

      await user.click(screen.getByRole('button', { name: 'Next' }));
      await user.click(screen.getByRole('button', { name: 'Next' }));

      expect(await within(panels()).findAllByText('Episode 12 with Sarah, at the old station')).toHaveLength(2);
      for (const name of ['Guests', 'Topics', 'Locations']) expect(within(panels()).getByText(name)).toBeInTheDocument();
    });
  });

  describe('the example never reaches the server and leaves the account’s reads as they were', () => {
    const savedKeys = async () =>
      (await entries<string, { queryKey: unknown[] }>(createDeviceStore('cockpit-saved-reads', 'reads'))).map(
        ([, read]) => JSON.stringify(read.queryKey),
      );

    it('asks nothing of the server, however many tabs are clicked, and holds none of itself afterwards', async () => {
      const client = new QueryClient();
      client.setQueryData(['snapshot', 'ws-work'], aWorkspace([anItem(1, { title: 'My own thing' })]));
      const { user } = inTheApp('workspace', client);
      await user.click(screen.getByRole('button', { name: /Show me what a/ }));
      await example();

      for (const tab of ['Work', 'Private']) await user.click(document.querySelector(`[data-example-workspace="${tab}"]`)!);
      for (const tab of ['Admin', 'Volleyball club', 'Podcast']) {
        await user.click(document.querySelector(`[data-example-dashboard="${tab}"]`)!);
      }
      await user.keyboard('{Escape}');

      await waitFor(() => expect(screen.queryByRole('dialog', { name: /^What a/ })).not.toBeInTheDocument());
      expect(fetch).not.toHaveBeenCalled();
      expect(fetchSnapshot).not.toHaveBeenCalled();
      expect(sendCommand).not.toHaveBeenCalled();
      expect(client.getQueryCache().getAll().map((query) => query.queryKey)).toEqual([['snapshot', 'ws-work']]);
    });

    it('saves none of it on the device', async () => {
      const client = new QueryClient();
      const { user } = inTheApp('panel', client);
      await user.click(screen.getByRole('button', { name: /Show me what a/ }));
      await example();
      await user.click(screen.getByRole('button', { name: 'Next' }));
      await user.click(screen.getByRole('button', { name: 'Next' }));
      await user.keyboard('{Escape}');

      await waitFor(() => expect(screen.queryByRole('dialog', { name: /^What a/ })).not.toBeInTheDocument());
      expect((await savedKeys()).filter((key) => key.includes('example'))).toEqual([]);
    });

    it('does nothing when a row of the example is pressed', async () => {
      const { user } = inTheApp('workspace');
      await user.click(screen.getByRole('button', { name: /Show me what a/ }));
      await example();
      const row = await within(document.querySelector('[data-example-lit="inbox"]') as HTMLElement).findByText(
        'Who drives on Saturday?',
      );

      // The body of the example is inert, so a press is not delivered at all.
      expect(row.closest('[inert]')).not.toBeNull();
      await user.click(row).catch(() => undefined);

      expect(sent).not.toHaveBeenCalled();
      expect(screen.queryByRole('dialog', { name: /Who drives/ })).not.toBeInTheDocument();
    });
  });
});
