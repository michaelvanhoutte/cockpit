import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import type { SourceAccount } from '@cockpit/shared';
import ManageConnections from '../../../src/components/ManageConnections';
import type { ConnectOutcome, RefusedBecause } from '../../../src/connections';
import { timeOfDayLabel } from '../../../src/dateFormat';
import { useCheckConnectionNow } from '../../../src/api/queries';
import { changes } from '../../../src/api/changes';

/**
 * F1: what this window draws and what it sends, and nothing about what the
 * server stores. Whether a credential is really sealed, deleted or scoped to
 * one Workspace is proved against a real store in
 * apps/api/tests/integration/http/connections.test.ts; that a
 * person can connect one and see the row is the browser walk in
 * tests/e2e/connections.test.ts.
 */

/** What the list read answers with, per case. */
const held = vi.hoisted(() => ({
  sourceAccounts: [] as SourceAccount[],
  /** What the registry's list answers with: Teams, as in an environment that has its bot. */
  registry: [] as {
    id: string;
    displayName: string;
    cardText: string;
    asksFirst: boolean;
    refusals?: Record<string, string>;
    choice?: { question: string; options: { value: string; label: string }[]; note?: string; modes?: unknown };
    pulled?: boolean;
    textedCode?: { textTo: string };
    permissions?: { code: string; granted?: string; withheld?: string }[];
  }[],
  /** What the Workspace's snapshot calls each source (issue 927). */
  sourceNames: {} as Record<string, string> | undefined,
  /** What the Workspace's snapshot says of the account's Email to Cockpit address (issue 1466): none where the environment receives no mail. */
  emailToCockpit: null as { domain: string; localPart: string | null } | null,
  /** The commands a window sent through the Workspace's command path, and whether it refuses them (issue 2203). */
  commands: [] as { name: string; payload: { workspaceId: string; name: string } }[],
  commandFails: false,
  /** Whether the list of connections itself fails to read. */
  listFails: false,
  /** What a connection's history read answers with, or that it fails (issue 1140). */
  history: [] as unknown[] | 'fails',
  /** Whether that read says older lines remain than it carries (issue 1145). */
  olderRemain: false,
  /** The connection each history read was for. */
  historyAskedFor: [] as string[],
  /** The Items a press on a named Item asked to open (issue 1141). */
  opened: [] as string[],
  /** What the two requests that connect a phone answer, and what each was sent (issue 1335). */
  phone: {
    code: { status: 200, body: {} as unknown },
    confirm: { status: 200, body: {} as unknown, connects: null as SourceAccount | null },
    sent: [] as { which: 'code' | 'confirm'; json: Record<string, string> }[],
    /** Whether a request fails before an answer arrives. */
    unreachable: false,
  },
}));

vi.mock('../../../src/itemForm', () => ({
  useOpenItem: () => (itemId: string) => {
    held.opened.push(itemId);
  },
}));

vi.mock('../../../src/api/queries', () => ({
  useCheckConnectionNow: vi.fn(),
  whyNotDone: () => 'That did not reach the server. Try again.',
  useSendCommand: () => (command: { name: string; payload: { workspaceId: string; name: string } }) => {
    held.commands.push(command);
    return held.commandFails ? Promise.reject(new Error('refused')) : Promise.resolve({ ok: true, applied: true });
  },
  // The Workspace's snapshot, of which the window reads what each source is called and the account's Email to Cockpit address.
  snapshotQuery: (workspaceId: string) => ({
    queryKey: ['snapshot', workspaceId],
    queryFn: () => Promise.resolve({ sourceNames: held.sourceNames, emailToCockpit: held.emailToCockpit }),
  }),
}));

// `ManageConnections` reads its own list straight off `api.v1.workspaces…` -
// this window's sole reason to be its own chunk (`WorkspaceTabs.tsx`,
// `bundle:budget`) - so the boundary this test mocks moved with it.
vi.mock('../../../src/api/client', () => ({
  api: {
    v1: {
      connectors: {
        $get: () => Promise.resolve(new Response(JSON.stringify({ connectors: held.registry }))),
      },
      workspaces: {
        ':workspaceId': {
          connections: {
            $get: () =>
              Promise.resolve(
                held.listFails
                  ? new Response('', { status: 500 })
                  : new Response(JSON.stringify({ sourceAccounts: held.sourceAccounts })),
              ),
            ':connectorId': {
              phone: {
                code: {
                  $post: ({ json }: { json: Record<string, string> }) => {
                    held.phone.sent.push({ which: 'code', json });
                    if (held.phone.unreachable) return Promise.reject(new TypeError('network'));
                    return Promise.resolve(Response.json(held.phone.code.body, { status: held.phone.code.status }));
                  },
                },
                confirm: {
                  $post: ({ json }: { json: Record<string, string> }) => {
                    held.phone.sent.push({ which: 'confirm', json });
                    if (held.phone.unreachable) return Promise.reject(new TypeError('network'));
                    if (held.phone.confirm.status === 200 && held.phone.confirm.connects) {
                      held.sourceAccounts = [...held.sourceAccounts, held.phone.confirm.connects];
                    }
                    return Promise.resolve(Response.json(held.phone.confirm.body, { status: held.phone.confirm.status }));
                  },
                },
              },
            },
            ':sourceAccountId': {
              history: {
                $get: ({ param }: { param: { sourceAccountId: string } }) => {
                  held.historyAskedFor.push(param.sourceAccountId);
                  return Promise.resolve(
                    held.history === 'fails'
                      ? new Response('', { status: 500 })
                      : new Response(JSON.stringify({ lines: held.history, olderRemain: held.olderRemain })),
                  );
                },
              },
            },
          },
        },
      },
    },
  },
  refusal: (what: string, status: number) => new Error(`${what} failed: ${status}`),
}));

const ADA: SourceAccount = {
  id: 'account-ada',
  connectorId: 'teams',
  displayName: 'Ada Lovelace',
  connectedAt: '2026-09-18T09:00:00.000Z',
  lastTestedAt: null,
  failingBecause: null,
  filesByName: false,
  dueInDays: null,
  granted: null,
  ownAlias: null,
};

const MICHAEL: SourceAccount = {
  id: 'account-michael',
  connectorId: 'teams',
  displayName: 'Michael',
  connectedAt: '2026-09-18T09:05:00.000Z',
  lastTestedAt: null,
  failingBecause: null,
  filesByName: false,
  dueInDays: null,
  granted: null,
  ownAlias: null,
};

let sent: ReturnType<typeof vi.fn>;
/** The connections a press on Check now asked for (issue 1143), and whether the request reaches the server. */
let checkedNow: string[] = [];
let checkNowReaches = true;
/** When the server says the press was taken, on its own clock (issue 1720). */
let pressedAt = '2026-10-16T12:00:00.000Z';
/** What the server answers a press: a check started, one already waiting to run, or one already running. */
let pressFinds: 'queued' | 'already queued' | 'running' = 'queued';
let client: QueryClient;

function showWindow(outcome?: ConnectOutcome, guest = false, because?: RefusedBecause, picker?: React.ReactNode, historyOfId?: string) {
  sent = vi.fn();
  // The queue is where a change is sent from; what it draws is ConnectionsAtOnce.test.tsx.
  vi.spyOn(changes, 'enqueue').mockImplementation((change) => {
    (sent as (sent: unknown) => void)(change);
    return Promise.resolve({ ok: true, applied: true });
  });
  vi.mocked(useCheckConnectionNow).mockReturnValue({
    mutate: (id: string, opts: { onSuccess?: (answer: { status: string; at: string }) => void; onError?: () => void }) => {
      checkedNow.push(id);
      if (checkNowReaches) opts.onSuccess?.({ status: pressFinds, at: pressedAt });
      else opts.onError?.();
    },
    isPending: false,
  } as unknown as ReturnType<typeof useCheckConnectionNow>);
  client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return render(
    <QueryClientProvider client={client}>
      <ManageConnections
        workspaceId="ws-work"
        workspaceName="Work"
        {...(outcome ? { outcome } : {})}
        {...(because ? { because } : {})}
        guest={guest}
        picker={picker}
        historyOfId={historyOfId}
        open
        onClose={() => {}}
      />
    </QueryClientProvider>,
  );
}

const TEAMS_CARD = {
  id: 'teams',
  displayName: 'Microsoft Teams',
  cardText: 'Sign in with Microsoft. Cockpit asks to read the chats and channel posts you paste a link to; where your organisation does not allow that, it reads who you are and nothing else.',
  asksFirst: false,
};

beforeEach(() => {
  held.sourceAccounts = [];
  held.listFails = false;
  held.commands = [];
  held.commandFails = false;
  held.registry = [TEAMS_CARD];
  held.history = [];
  held.olderRemain = false;
  held.historyAskedFor = [];
  held.opened = [];
  checkedNow = [];
  checkNowReaches = true;
  pressFinds = 'queued';
  held.phone.code = { status: 200, body: { number: '+32470123456' } };
  held.phone.confirm = { status: 200, body: { number: '+32470123456' }, connects: null };
  held.phone.sent = [];
  held.phone.unreachable = false;
  held.sourceNames = { teams: 'Microsoft Teams', gmail: 'Gmail' };
  held.emailToCockpit = null;
  vi.restoreAllMocks();
});

describe('Connector management', () => {
  describe('the window shows what this workspace has connected, and never a credential', () => {
    it('lists each connected account by the name the source gave it', async () => {
      held.sourceAccounts = [ADA, MICHAEL];

      showWindow();

      expect(await screen.findByText('Ada Lovelace')).toBeInTheDocument();
      expect(screen.getByText('Michael')).toBeInTheDocument();
      // One card each says its source; with something connected there is no gallery to say it a third time.
      await waitFor(() => expect(screen.getAllByText('Microsoft Teams')).toHaveLength(2));
    });

    /** "Take source names out of the shared contract", issue 927. */
    it.each([
      {
        situation: 'a source the environment no longer registers reads as its id',
        account: { ...ADA, connectorId: 'outlook' },
        reads: ['outlook'],
      },
      {
        situation: 'a source that follows something says it in its own words',
        account: { ...ADA, connectorId: 'outlook', follows: 'folder-7', followsLabel: 'folder Follow up' },
        names: { outlook: 'Outlook' },
        reads: ['Outlook', 'folder Follow up'],
      },
      {
        situation: 'a row from a release that sent no words for what it follows reads the value itself',
        account: { ...ADA, connectorId: 'outlook', follows: 'folder-7' },
        names: { outlook: 'Outlook' },
        reads: ['Outlook', 'folder-7'],
      },
      {
        situation: 'a stored copy from before the names were carried reads each as its id',
        account: ADA,
        names: undefined,
        reads: ['teams'],
      },
    ])('$situation', async ({ account, reads, ...rest }) => {
      if ('names' in rest) held.sourceNames = rest.names;
      held.sourceAccounts = [account];

      showWindow();

      for (const text of reads) expect(await screen.findByText(text)).toBeInTheDocument();
    });

    /**
     * "Nothing connected yet" is a claim about what this Workspace holds, so
     * it waits for an answer - drawn before one arrives, it would say so about
     * a Workspace with three connections while the read was in flight.
     */
    it('says nothing is connected only once the answer has come back', async () => {
      showWindow();

      expect(screen.queryByText(/Nothing connected yet/)).toBeNull();
      expect(await screen.findByText(/Nothing connected yet/)).toBeInTheDocument();
    });
  });

  describe('connecting leaves for the source, and says how the trip went on the way back', () => {
    /**
     * A whole-page navigation rather than a request, the same shape signing in
     * has - so what this asserts is the address the browser is sent to, which
     * is the whole of the control's behaviour.
     */
    it('sends the browser to this workspace’s own connect address', async () => {
      const leaving = vi.fn();
      vi.spyOn(window, 'location', 'get').mockReturnValue({
        assign: leaving,
      } as unknown as Location);
      showWindow();

      await userEvent.click(await screen.findByRole('button', { name: 'Connect Microsoft Teams' }));

      expect(leaving).toHaveBeenCalledWith('/v1/workspaces/ws-work/connections/teams/connect');
    });

    it('sends the browser to the connect address of whichever registered source’s Connect was pressed', async () => {
      const leaving = vi.fn();
      vi.spyOn(window, 'location', 'get').mockReturnValue({
        assign: leaving,
      } as unknown as Location);
      held.registry = [TEAMS_CARD, { ...TEAMS_CARD, id: 'notion', displayName: 'Notion', cardText: 'Pages.' }];
      showWindow();

      await userEvent.click(await screen.findByRole('button', { name: 'Connect Notion' }));

      expect(leaving).toHaveBeenCalledWith('/v1/workspaces/ws-work/connections/notion/connect');
    });

    it('says so when the trip came back refused', async () => {
      showWindow('refused');

      expect(await screen.findByRole('alert')).toHaveTextContent(/Nothing was stored/);
    });

    it('says nothing about a trip that came back connected', async () => {
      held.sourceAccounts = [ADA];

      showWindow('connected');

      expect(await screen.findByText('Ada Lovelace')).toBeInTheDocument();
      expect(screen.queryByRole('alert')).toBeNull();
    });

    it.each([
      {
        situation: 'a reason the connector listed',
        because: { connectorId: 'notion', code: 'no-offline' },
        says: 'Notion did not let Cockpit stay signed in. Nothing was stored.',
      },
      {
        situation: 'a reason its listing does not hold',
        because: { connectorId: 'notion', code: 'typed-into-the-address' },
        says: /^That did not connect\. Nothing was stored\. Try again\.$/,
      },
      {
        situation: 'a code that is a name every object has',
        because: { connectorId: 'notion', code: 'constructor' },
        says: /^That did not connect\. Nothing was stored\. Try again\.$/,
      },
      {
        situation: 'a connector that is not listed',
        because: { connectorId: 'nobody', code: 'no-offline' },
        says: /^That did not connect\. Nothing was stored\. Try again\.$/,
      },
    ])('back from a source whose own step refused the grant, with $situation, it says what the listing gives', async ({ because, says }) => {
      held.registry = [
        { id: 'notion', displayName: 'Notion', cardText: 'Pages.', asksFirst: false, refusals: { 'no-offline': 'Notion did not let Cockpit stay signed in. Nothing was stored.' } },
      ];
      showWindow('refused', false, because);

      expect(await screen.findByText(says)).toBeInTheDocument();
    });
  });

  /** "Ask a connection's one choice on connecting, and change it later", issue 942. */
  describe('a connector’s one choice is asked before Connect and changed from the connection’s row', () => {
    const NOTION_CARD = {
      id: 'notion',
      displayName: 'Notion',
      cardText: 'Pages arrive as items.',
      asksFirst: true,
      choice: {
        question: 'Bring in',
        options: [
          { value: 'starred', label: 'Starred pages' },
          { value: 'all', label: 'Every page' },
        ],
      },
    };
    const PAGES: SourceAccount = {
      ...ADA,
      id: 'account-pages',
      connectorId: 'notion',
      displayName: 'Ada’s pages',
      follows: 'starred',
      followsLabel: 'Starred pages',
    };

    beforeEach(() => {
      held.registry = [TEAMS_CARD, NOTION_CARD];
      held.sourceNames = { ...held.sourceNames, notion: 'Notion' };
    });

    it('asks the question before navigating, then connects with the option picked', async () => {
      const leaving = vi.fn();
      vi.spyOn(window, 'location', 'get').mockReturnValue({ assign: leaving } as unknown as Location);
      showWindow();

      await userEvent.click(await screen.findByRole('button', { name: 'Connect Notion' }));

      const asked = await screen.findByRole('dialog', { name: 'Connect Notion' });
      expect(leaving).not.toHaveBeenCalled();
      expect(within(asked).getByRole('radio', { name: 'Starred pages' })).toBeChecked();
      await userEvent.click(within(asked).getByRole('radio', { name: 'Every page' }));
      await userEvent.click(within(asked).getByRole('button', { name: 'Connect' }));
      expect(leaving).toHaveBeenCalledWith('/v1/workspaces/ws-work/connections/notion/connect?choice=all');
    });

    it('cancelling the question goes nowhere', async () => {
      const leaving = vi.fn();
      vi.spyOn(window, 'location', 'get').mockReturnValue({ assign: leaving } as unknown as Location);
      showWindow();
      await userEvent.click(await screen.findByRole('button', { name: 'Connect Notion' }));

      await userEvent.click(within(await screen.findByRole('dialog', { name: 'Connect Notion' })).getByRole('button', { name: 'Cancel' }));

      expect(leaving).not.toHaveBeenCalled();
      await waitFor(() => expect(screen.queryByRole('dialog', { name: 'Connect Notion' })).toBeNull());
    });

    it('a connector that declares no choice navigates at once, as before', async () => {
      const leaving = vi.fn();
      vi.spyOn(window, 'location', 'get').mockReturnValue({ assign: leaving } as unknown as Location);
      showWindow();

      await userEvent.click(await screen.findByRole('button', { name: 'Connect Microsoft Teams' }));

      expect(leaving).toHaveBeenCalledWith('/v1/workspaces/ws-work/connections/teams/connect');
      expect(screen.queryByRole('dialog', { name: /^Connect / })).toBeNull();
    });

    it('the card shows the label of the choice it was connected under, as a chip under its source', async () => {
      held.sourceAccounts = [PAGES];

      showWindow();

      expect(await screen.findByText('Starred pages')).toBeInTheDocument();
      expect(screen.getByText('Notion')).toBeInTheDocument();
    });

    it.each([
      { situation: 'choosing the other option sends the change for this workspace and this row', choose: 'Every page', sends: 'all' },
      { situation: 'Save with the option unchanged sends nothing', choose: null, sends: null },
    ])('$situation', async ({ choose, sends }) => {
      held.sourceAccounts = [PAGES];
      showWindow();

      await userEvent.click(await screen.findByRole('button', { name: 'Actions for Ada’s pages' }));
      await userEvent.click(await screen.findByRole('menuitem', { name: 'Change…' }));
      const changing = await screen.findByRole('dialog', { name: 'Change Ada’s pages' });
      expect(within(changing).getByRole('radio', { name: 'Starred pages' })).toBeChecked();
      if (choose) await userEvent.click(within(changing).getByRole('radio', { name: choose }));
      await userEvent.click(within(changing).getByRole('button', { name: 'Save' }));

      if (sends) {
        expect(sent).toHaveBeenCalledTimes(1);
        expect(sent.mock.calls[0]![0]).toMatchObject({
          name: 'set_connection_choice',
          payload: { workspaceId: 'ws-work', sourceAccountId: 'account-pages', choice: sends },
        });
      } else {
        expect(sent).not.toHaveBeenCalled();
        await waitFor(() => expect(screen.queryByRole('dialog', { name: 'Change Ada’s pages' })).toBeNull());
      }
    });

    it('Change… is offered only on a row whose connector declares a choice', async () => {
      held.sourceAccounts = [ADA];
      showWindow();

      await userEvent.click(await screen.findByRole('button', { name: 'Actions for Ada Lovelace' }));

      expect(screen.getByRole('menuitem', { name: 'Disconnect' })).toBeInTheDocument();
      expect(screen.queryByRole('menuitem', { name: 'Change…' })).toBeNull();
    });
  });

  /** "File Outlook mail on the Panel named after its category", issue 1146. */
  describe('the tick box appears for a connector that reports names, and says what it saves', () => {
    const MAIL_CARD = {
      id: 'outlook',
      displayName: 'Outlook',
      cardText: 'Messages you flag arrive as items.',
      asksFirst: true,
      choice: { question: 'Bring in messages', options: [{ value: 'flag', label: 'Flagged' }] },
      names: { noun: 'category', example: 'a message with the category' },
    };
    const PAGES_CARD = {
      id: 'notion',
      displayName: 'Notion',
      cardText: 'Pages arrive as items.',
      asksFirst: true,
      choice: { question: 'Bring in', options: [{ value: 'starred', label: 'Starred pages' }] },
    };
    const MAIL: SourceAccount = {
      ...ADA,
      id: 'account-mail',
      connectorId: 'outlook',
      displayName: 'Ada’s mail',
      lastTestedAt: '2026-10-16T09:00:00.000Z',
      follows: 'flag',
      followsLabel: 'Flagged',
    };
    const PAGES: SourceAccount = { ...ADA, id: 'account-pages', connectorId: 'notion', displayName: 'Ada’s pages', follows: 'starred' };
    const TICK_BOX = 'File it on the panel named after its category';

    beforeEach(() => {
      held.registry = [MAIL_CARD, PAGES_CARD];
      held.sourceNames = { ...held.sourceNames, outlook: 'Outlook', notion: 'Notion' };
    });

    async function change(displayName: string): Promise<HTMLElement> {
      await userEvent.click(await screen.findByRole('button', { name: `Actions for ${displayName}` }));
      await userEvent.click(await screen.findByRole('menuitem', { name: 'Change…' }));
      return screen.findByRole('dialog', { name: `Change ${displayName}` });
    }

    it('offers it in the connector’s own noun, with the line saying what it does, on a connector that reports names', async () => {
      held.sourceAccounts = [MAIL];
      showWindow();

      const changing = await change('Ada’s mail');

      expect(within(changing).getByRole('checkbox', { name: TICK_BOX })).not.toBeChecked();
      expect(
        within(changing).getByText(
          'So a message with the category Customer Atlas lands on the Customer Atlas panel instead of the Inbox. A category that matches no panel, or panels on two dashboards, leaves it in the Inbox.',
        ),
      ).toBeInTheDocument();
    });

    /** "File Gmail conversations on the Panel named after their label", issue 1148. */
    it('says label for Gmail, from the connector’s own noun, in the box, the line under it and the row', async () => {
      const GMAIL_CARD = {
          id: 'gmail',
          displayName: 'Gmail',
          cardText: 'Conversations you label Cockpit arrive as items.',
          asksFirst: true,
          choice: { question: 'Bring in conversations', options: [{ value: 'label', label: 'Labelled Cockpit' }] },
          names: { noun: 'label', example: 'a conversation labelled' },
      };
      held.registry = [GMAIL_CARD];
      held.sourceAccounts = [
        {
          ...MAIL,
          id: 'account-gmail',
          connectorId: 'gmail',
          displayName: 'Ada’s Gmail',
          follows: 'label',
          followsLabel: 'Labelled Cockpit',
          filesByName: true,
        },
      ];
      showWindow();

      expect(await screen.findByText('Labelled Cockpit')).toBeInTheDocument();
      expect(screen.getByText('Files by label')).toBeInTheDocument();
      expect(screen.getByText(/^Checked /)).toBeInTheDocument();
      const changing = await change('Ada’s Gmail');

      expect(within(changing).getByRole('checkbox', { name: 'File it on the panel named after its label' })).toBeChecked();
      expect(
        within(changing).getByText(
          'So a conversation labelled Customer Atlas lands on the Customer Atlas panel instead of the Inbox. A label that matches no panel, or panels on two dashboards, leaves it in the Inbox.',
        ),
      ).toBeInTheDocument();
    });

    it('offers none on a connector that reports no names', async () => {
      held.sourceAccounts = [PAGES];
      showWindow();

      const changing = await change('Ada’s pages');

      expect(within(changing).queryByRole('checkbox')).toBeNull();
    });

    it.each([
      { situation: 'opened while on, Save with nothing changed sends nothing', on: true, tick: false, sends: null },
      { situation: 'opened while off, Save with nothing changed sends nothing', on: false, tick: false, sends: null },
      { situation: 'ticked and saved, it sends the switch on for this workspace and this row', on: false, tick: true, sends: true },
      { situation: 'unticked and saved, it sends the switch off', on: true, tick: true, sends: false },
    ])('$situation', async ({ on, tick, sends }) => {
      held.sourceAccounts = [{ ...MAIL, filesByName: on }];
      showWindow();

      const changing = await change('Ada’s mail');
      const box = within(changing).getByRole('checkbox', { name: TICK_BOX });
      expect((box as HTMLInputElement).checked).toBe(on);
      if (tick) await userEvent.click(box);
      await userEvent.click(within(changing).getByRole('button', { name: 'Save' }));

      if (sends === null) expect(sent).not.toHaveBeenCalled();
      else {
        expect(sent).toHaveBeenCalledTimes(1);
        expect(sent.mock.calls[0]![0]).toMatchObject({
          name: 'set_connection_files_by_name',
          payload: { workspaceId: 'ws-work', sourceAccountId: 'account-mail', filesByName: sends },
        });
      }
      await waitFor(() => expect(screen.queryByRole('dialog', { name: 'Change Ada’s mail' })).toBeNull());
    });

    it.each([
      { situation: 'a card filing by name says so, in the connector’s noun', on: true },
      { situation: 'a card not filing by name says nothing of it', on: false },
    ])('$situation', async ({ on }) => {
      held.sourceAccounts = [{ ...MAIL, filesByName: on }];

      showWindow();

      expect(await screen.findByText('Flagged')).toBeInTheDocument();
      expect(screen.queryByText('Files by category') !== null).toBe(on);
    });
  });

  /** "Ask on Connect whether a mail connection files by label or category", issue 1147. */
  describe('Connect asks whether the connection files by name, and Reconnect starts at the row’s own answer', () => {
    const MAIL_CARD = {
      id: 'outlook',
      displayName: 'Outlook',
      cardText: 'Messages you flag arrive as items.',
      asksFirst: true,
      choice: { question: 'Bring in messages', options: [{ value: 'flag', label: 'Flagged' }] },
      names: { noun: 'category', example: 'a message with the category' },
    };
    const NAMES_ONLY_CARD = { ...MAIL_CARD, id: 'names-only', displayName: 'Names only', choice: undefined };
    const PAGES_CARD = {
      id: 'notion',
      displayName: 'Notion',
      cardText: 'Pages arrive as items.',
      asksFirst: true,
      choice: { question: 'Bring in', options: [{ value: 'starred', label: 'Starred pages' }] },
    };
    const FAILING_MAIL: SourceAccount = {
      ...ADA,
      id: 'account-mail',
      connectorId: 'outlook',
      displayName: 'Ada’s mail',
      follows: 'flag',
      followsLabel: 'Flagged',
      failingBecause: 'Microsoft no longer accepts the sign-in.',
    };
    const TICK_BOX = 'File it on the panel named after its category';

    beforeEach(() => {
      held.registry = [TEAMS_CARD, MAIL_CARD, NAMES_ONLY_CARD, PAGES_CARD];
      held.sourceNames = { ...held.sourceNames, outlook: 'Outlook', notion: 'Notion', 'names-only': 'Names only' };
    });

    function leavingTo(): ReturnType<typeof vi.fn> {
      const leaving = vi.fn();
      vi.spyOn(window, 'location', 'get').mockReturnValue({ assign: leaving } as unknown as Location);
      return leaving;
    }

    it.each([
      { situation: 'left unticked, Connect carries a no', tick: false, leaves: '/v1/workspaces/ws-work/connections/outlook/connect?choice=flag&filesByName=false' },
      { situation: 'ticked, Connect carries a yes', tick: true, leaves: '/v1/workspaces/ws-work/connections/outlook/connect?choice=flag&filesByName=true' },
    ])('Connect starts unticked and, $situation', async ({ tick, leaves }) => {
      const leaving = leavingTo();
      showWindow();

      await userEvent.click(await screen.findByRole('button', { name: 'Connect Outlook' }));
      const asked = await screen.findByRole('dialog', { name: 'Connect Outlook' });
      const box = within(asked).getByRole('checkbox', { name: TICK_BOX });
      expect(box).not.toBeChecked();
      if (tick) await userEvent.click(box);
      expect(leaving).not.toHaveBeenCalled();
      await userEvent.click(within(asked).getByRole('button', { name: 'Connect' }));

      expect(leaving).toHaveBeenCalledWith(leaves);
    });

    it('asks even where the connector has no choice to ask, and carries the answer alone', async () => {
      const leaving = leavingTo();
      showWindow();

      await userEvent.click(await screen.findByRole('button', { name: 'Connect Names only' }));
      const asked = await screen.findByRole('dialog', { name: 'Connect Names only' });
      await userEvent.click(within(asked).getByRole('checkbox', { name: TICK_BOX }));
      await userEvent.click(within(asked).getByRole('button', { name: 'Connect' }));

      expect(leaving).toHaveBeenCalledWith('/v1/workspaces/ws-work/connections/names-only/connect?filesByName=true');
    });

    it.each([
      { situation: 'a row filing by name starts ticked, and keeps it', on: true, leaves: 'filesByName=true' },
      { situation: 'a row not filing by name starts unticked', on: false, leaves: 'filesByName=false' },
    ])('Reconnect on $situation', async ({ on, leaves }) => {
      const leaving = leavingTo();
      held.sourceAccounts = [{ ...FAILING_MAIL, filesByName: on }];
      showWindow();

      await userEvent.click(await screen.findByRole('button', { name: 'Actions for Ada’s mail' }));
      await userEvent.click(await screen.findByRole('menuitem', { name: 'Reconnect' }));
      const asked = await screen.findByRole('dialog', { name: 'Connect Outlook' });
      expect((within(asked).getByRole('checkbox', { name: TICK_BOX }) as HTMLInputElement).checked).toBe(on);
      await userEvent.click(within(asked).getByRole('button', { name: 'Connect' }));

      expect(leaving).toHaveBeenCalledWith(`/v1/workspaces/ws-work/connections/outlook/connect?choice=flag&${leaves}`);
    });

    it('Reconnect carries the answer given on that Reconnect, not the row’s', async () => {
      const leaving = leavingTo();
      held.sourceAccounts = [{ ...FAILING_MAIL, filesByName: true }];
      showWindow();

      await userEvent.click(await screen.findByRole('button', { name: 'Actions for Ada’s mail' }));
      await userEvent.click(await screen.findByRole('menuitem', { name: 'Reconnect' }));
      const asked = await screen.findByRole('dialog', { name: 'Connect Outlook' });
      await userEvent.click(within(asked).getByRole('checkbox', { name: TICK_BOX }));
      await userEvent.click(within(asked).getByRole('button', { name: 'Connect' }));

      expect(leaving).toHaveBeenCalledWith('/v1/workspaces/ws-work/connections/outlook/connect?choice=flag&filesByName=false');
    });

    it('a connector that reports no names asks no tick box', async () => {
      leavingTo();
      showWindow();

      await userEvent.click(await screen.findByRole('button', { name: 'Connect Notion' }));
      const asked = await screen.findByRole('dialog', { name: 'Connect Notion' });

      expect(within(asked).queryByRole('checkbox')).toBeNull();
    });
  });

  /** "Give each email a Gmail or Outlook connection brings in a due date a set number of days out", issue 1409. */
  describe('Connect and Change… ask whether to give each Item a due date, and in how many days', () => {
    const MAIL_CARD = {
      id: 'outlook',
      displayName: 'Outlook',
      cardText: 'Messages you flag arrive as items.',
      asksFirst: true,
      pulled: true,
      choice: { question: 'Bring in messages', options: [{ value: 'flag', label: 'Flagged' }] },
      names: { noun: 'category', example: 'a message with the category' },
    };
    const DUE_ONLY_CARD = { ...MAIL_CARD, id: 'due-only', displayName: 'Due only', choice: undefined, names: undefined };
    const MAIL: SourceAccount = {
      ...ADA,
      id: 'account-mail',
      connectorId: 'outlook',
      displayName: 'Ada’s mail',
      lastTestedAt: '2026-10-16T09:00:00.000Z',
      follows: 'flag',
      followsLabel: 'Flagged',
      pulled: true,
    };
    const FAILING_MAIL: SourceAccount = { ...MAIL, failingBecause: 'Microsoft no longer accepts the sign-in.' };
    const FILE_BOX = 'File it on the panel named after its category';
    const DUE_BOX = 'Give it a due date';
    const DAYS = 'Days after it arrives';

    beforeEach(() => {
      held.registry = [TEAMS_CARD, MAIL_CARD, DUE_ONLY_CARD];
      held.sourceNames = { ...held.sourceNames, outlook: 'Outlook', 'due-only': 'Due only' };
    });

    function leavingTo(): ReturnType<typeof vi.fn> {
      const leaving = vi.fn();
      vi.spyOn(window, 'location', 'get').mockReturnValue({ assign: leaving } as unknown as Location);
      return leaving;
    }

    async function change(displayName: string): Promise<HTMLElement> {
      await userEvent.click(await screen.findByRole('button', { name: `Actions for ${displayName}` }));
      await userEvent.click(await screen.findByRole('menuitem', { name: 'Change…' }));
      return screen.findByRole('dialog', { name: `Change ${displayName}` });
    }

    it('Connect opens with the tick box unticked, under the one for filing by name, and the days not yet asked', async () => {
      leavingTo();
      showWindow();

      await userEvent.click(await screen.findByRole('button', { name: 'Connect Outlook' }));
      const asked = await screen.findByRole('dialog', { name: 'Connect Outlook' });

      const due = within(asked).getByRole('checkbox', { name: DUE_BOX });
      expect(due).not.toBeChecked();
      const filing = within(asked).getByRole('checkbox', { name: FILE_BOX });
      expect(filing.compareDocumentPosition(due) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
      expect(within(asked).queryByRole('spinbutton')).toBeNull();
      expect(
        within(asked).getByText('So you are reminded to follow up. A date the message names, or one you set, comes first.'),
      ).toBeInTheDocument();
    });

    it('ticking it asks the days, which start at 3, with the words after the number', async () => {
      leavingTo();
      showWindow();
      await userEvent.click(await screen.findByRole('button', { name: 'Connect Outlook' }));
      const asked = await screen.findByRole('dialog', { name: 'Connect Outlook' });

      await userEvent.click(within(asked).getByRole('checkbox', { name: DUE_BOX }));

      const days = within(asked).getByRole('spinbutton', { name: DAYS });
      expect(days).toHaveValue(3);
      expect(days).toHaveAttribute('min', '1');
      expect(days).toHaveAttribute('max', '365');
      expect(within(asked).getByText('days after it arrives')).toBeInTheDocument();
    });

    it.each([
      { situation: 'left unticked, Connect carries none', days: null, leaves: 'choice=flag&filesByName=false&dueInDays=none' },
      { situation: 'ticked at 3, Connect carries 3', days: '3', leaves: 'choice=flag&filesByName=false&dueInDays=3' },
      { situation: 'ticked at 365, Connect carries 365', days: '365', leaves: 'choice=flag&filesByName=false&dueInDays=365' },
    ])('Connect, $situation', async ({ days, leaves }) => {
      const leaving = leavingTo();
      showWindow();
      await userEvent.click(await screen.findByRole('button', { name: 'Connect Outlook' }));
      const asked = await screen.findByRole('dialog', { name: 'Connect Outlook' });
      if (days !== null) {
        await userEvent.click(within(asked).getByRole('checkbox', { name: DUE_BOX }));
        await userEvent.clear(within(asked).getByRole('spinbutton', { name: DAYS }));
        await userEvent.type(within(asked).getByRole('spinbutton', { name: DAYS }), days);
      }

      await userEvent.click(within(asked).getByRole('button', { name: 'Connect' }));

      expect(leaving).toHaveBeenCalledWith(`/v1/workspaces/ws-work/connections/outlook/connect?${leaves}`);
    });

    it('asks even where the connector has no choice and reports no names, and carries the answer alone', async () => {
      const leaving = leavingTo();
      showWindow();

      await userEvent.click(await screen.findByRole('button', { name: 'Connect Due only' }));
      const asked = await screen.findByRole('dialog', { name: 'Connect Due only' });
      await userEvent.click(within(asked).getByRole('checkbox', { name: DUE_BOX }));
      await userEvent.click(within(asked).getByRole('button', { name: 'Connect' }));

      expect(leaving).toHaveBeenCalledWith('/v1/workspaces/ws-work/connections/due-only/connect?dueInDays=3');
    });

    it('asks nothing of a connector that is not pulled', async () => {
      const leaving = leavingTo();
      showWindow();

      await userEvent.click(await screen.findByRole('button', { name: 'Connect Microsoft Teams' }));

      expect(leaving).toHaveBeenCalledWith('/v1/workspaces/ws-work/connections/teams/connect');
      expect(screen.queryByRole('checkbox', { name: DUE_BOX })).toBeNull();
    });

    it.each([
      { situation: 'a row giving 3 days starts ticked at 3', held: 3, ticked: true, leaves: 'dueInDays=3' },
      { situation: 'a row giving none starts unticked', held: null, ticked: false, leaves: 'dueInDays=none' },
    ])('Reconnect on $situation', async ({ held: days, ticked, leaves }) => {
      const leaving = leavingTo();
      held.sourceAccounts = [{ ...FAILING_MAIL, dueInDays: days }];
      showWindow();

      await userEvent.click(await screen.findByRole('button', { name: 'Actions for Ada’s mail' }));
      await userEvent.click(await screen.findByRole('menuitem', { name: 'Reconnect' }));
      const asked = await screen.findByRole('dialog', { name: 'Connect Outlook' });
      expect((within(asked).getByRole('checkbox', { name: DUE_BOX }) as HTMLInputElement).checked).toBe(ticked);
      if (days !== null) expect(within(asked).getByRole('spinbutton', { name: DAYS })).toHaveValue(days);
      await userEvent.click(within(asked).getByRole('button', { name: 'Connect' }));

      expect(leaving).toHaveBeenCalledWith(`/v1/workspaces/ws-work/connections/outlook/connect?choice=flag&filesByName=false&${leaves}`);
    });

    it.each([
      { situation: 'no number', typed: null },
      { situation: '0', typed: '0' },
      { situation: '366', typed: '366' },
      { situation: 'a part of a day', typed: '1.5' },
    ])('Connect with $situation is refused beside the field, and goes nowhere', async ({ typed }) => {
      const leaving = leavingTo();
      showWindow();
      await userEvent.click(await screen.findByRole('button', { name: 'Connect Outlook' }));
      const asked = await screen.findByRole('dialog', { name: 'Connect Outlook' });
      await userEvent.click(within(asked).getByRole('checkbox', { name: DUE_BOX }));
      await userEvent.clear(within(asked).getByRole('spinbutton', { name: DAYS }));
      if (typed !== null) await userEvent.type(within(asked).getByRole('spinbutton', { name: DAYS }), typed);

      await userEvent.click(within(asked).getByRole('button', { name: 'Connect' }));

      expect(within(asked).getByRole('alert')).toHaveTextContent('Use a whole number from 1 to 365.');
      expect(leaving).not.toHaveBeenCalled();
    });

    it('offers the same box and days under Change…, ticked at the days the row holds', async () => {
      held.sourceAccounts = [{ ...MAIL, dueInDays: 3 }];
      showWindow();

      const changing = await change('Ada’s mail');

      expect(within(changing).getByRole('checkbox', { name: DUE_BOX })).toBeChecked();
      expect(within(changing).getByRole('spinbutton', { name: DAYS })).toHaveValue(3);
    });

    it.each([
      { situation: 'opened while giving 3 days, Save with nothing changed sends nothing', held: 3, tick: false, days: null, sends: undefined },
      { situation: 'opened while giving none, Save with nothing changed sends nothing', held: null, tick: false, days: null, sends: undefined },
      { situation: 'ticked and 7 typed, it sends 7 for this workspace and this row', held: null, tick: true, days: '7', sends: 7 },
      { situation: 'ticked and left at the start, it sends 3', held: null, tick: true, days: null, sends: 3 },
      { situation: 'unticked, it sends none', held: 3, tick: true, days: null, sends: null },
      { situation: 'the days changed from 3 to 7, it sends 7', held: 3, tick: false, days: '7', sends: 7 },
    ])('Change…, $situation', async ({ held: days, tick, days: typed, sends }) => {
      held.sourceAccounts = [{ ...MAIL, dueInDays: days }];
      showWindow();
      const changing = await change('Ada’s mail');
      if (tick) await userEvent.click(within(changing).getByRole('checkbox', { name: DUE_BOX }));
      if (typed !== null) {
        await userEvent.clear(within(changing).getByRole('spinbutton', { name: DAYS }));
        await userEvent.type(within(changing).getByRole('spinbutton', { name: DAYS }), typed);
      }

      await userEvent.click(within(changing).getByRole('button', { name: 'Save' }));

      if (sends === undefined) expect(sent).not.toHaveBeenCalled();
      else {
        expect(sent).toHaveBeenCalledTimes(1);
        expect(sent.mock.calls[0]![0]).toMatchObject({
          name: 'set_connection_due_in_days',
          payload: { workspaceId: 'ws-work', sourceAccountId: 'account-mail', dueInDays: sends },
        });
      }
      await waitFor(() => expect(screen.queryByRole('dialog', { name: 'Change Ada’s mail' })).toBeNull());
    });

    it.each([
      { situation: 'no number', typed: null },
      { situation: '0', typed: '0' },
      { situation: '366', typed: '366' },
    ])('Save with $situation is refused beside the field, sends nothing and keeps the form open', async ({ typed }) => {
      held.sourceAccounts = [{ ...MAIL, dueInDays: 3 }];
      showWindow();
      const changing = await change('Ada’s mail');
      await userEvent.clear(within(changing).getByRole('spinbutton', { name: DAYS }));
      if (typed !== null) await userEvent.type(within(changing).getByRole('spinbutton', { name: DAYS }), typed);

      await userEvent.click(within(changing).getByRole('button', { name: 'Save' }));

      expect(within(changing).getByRole('alert')).toHaveTextContent('Use a whole number from 1 to 365.');
      expect(sent).not.toHaveBeenCalled();
      expect(screen.getByRole('dialog', { name: 'Change Ada’s mail' })).toBeInTheDocument();
    });

    it('takes the refusal back once the number is changed', async () => {
      held.sourceAccounts = [{ ...MAIL, dueInDays: 3 }];
      showWindow();
      const changing = await change('Ada’s mail');
      await userEvent.clear(within(changing).getByRole('spinbutton', { name: DAYS }));
      await userEvent.click(within(changing).getByRole('button', { name: 'Save' }));
      expect(within(changing).getByRole('alert')).toBeInTheDocument();

      await userEvent.type(within(changing).getByRole('spinbutton', { name: DAYS }), '5');

      expect(within(changing).queryByRole('alert')).toBeNull();
    });

    it('offers no due date to a connection that is not pulled', async () => {
      held.registry = [TEAMS_CARD, { ...MAIL_CARD, id: 'notion', displayName: 'Notion', pulled: false }];
      held.sourceAccounts = [{ ...ADA, connectorId: 'notion', displayName: 'Ada’s pages', follows: 'flag' }];
      showWindow();

      const changing = await change('Ada’s pages');

      expect(within(changing).queryByRole('checkbox', { name: DUE_BOX })).toBeNull();
    });

    it.each([
      { situation: 'a card giving 3 days says so beside the mark', days: 3, chip: 'Due 3 days after' },
      { situation: 'a card giving 1 day says it in the singular', days: 1, chip: 'Due 1 day after' },
      { situation: 'a card giving none says nothing of it', days: null, chip: null },
    ])('$situation', async ({ days, chip }) => {
      held.sourceAccounts = [{ ...MAIL, dueInDays: days }];

      showWindow();

      expect(await screen.findByText('Flagged')).toBeInTheDocument();
      expect(screen.queryByText(/^Due \d+ days? after$/)?.textContent ?? null).toBe(chip);
    });
  });

  /** "Outlook capture: a mail you Cc to your Cockpit alias arrives To do…", issue 1760. */
  describe('Connect and Change… ask for your Cockpit alias on an Outlook connection, and its card names it', () => {
    const OUTLOOK_CARD = {
      id: 'outlook',
      displayName: 'Outlook',
      cardText: 'Messages you flag arrive as items.',
      asksFirst: true,
      pulled: true,
      asksOwnAlias: true,
      choice: { question: 'Bring in messages', options: [{ value: 'flag', label: 'Flagged' }] },
    };
    const GMAIL_CARD = { ...OUTLOOK_CARD, id: 'gmail', displayName: 'Gmail', asksOwnAlias: undefined };
    const MAIL: SourceAccount = {
      ...ADA,
      id: 'account-mail',
      connectorId: 'outlook',
      displayName: 'Ada’s mail',
      lastTestedAt: '2026-10-16T09:00:00.000Z',
      follows: 'flag',
      followsLabel: 'Flagged',
      pulled: true,
    };
    const ALIAS = 'Your Cockpit alias';
    const REFUSED = 'Use an email address, or leave it empty.';

    beforeEach(() => {
      held.registry = [TEAMS_CARD, OUTLOOK_CARD, GMAIL_CARD];
      held.sourceNames = { ...held.sourceNames, outlook: 'Outlook', gmail: 'Gmail' };
    });

    function leavingTo(): ReturnType<typeof vi.fn> {
      const leaving = vi.fn();
      vi.spyOn(window, 'location', 'get').mockReturnValue({ assign: leaving } as unknown as Location);
      return leaving;
    }

    async function change(displayName: string): Promise<HTMLElement> {
      await userEvent.click(await screen.findByRole('button', { name: `Actions for ${displayName}` }));
      await userEvent.click(await screen.findByRole('menuitem', { name: 'Change…' }));
      return screen.findByRole('dialog', { name: `Change ${displayName}` });
    }

    it('Connect asks it, empty, under the mark question, and says what it does', async () => {
      leavingTo();
      showWindow();

      await userEvent.click(await screen.findByRole('button', { name: 'Connect Outlook' }));
      const asked = await screen.findByRole('dialog', { name: 'Connect Outlook' });

      const field = within(asked).getByRole('textbox', { name: ALIAS });
      expect(field).toHaveValue('');
      const mark = within(asked).getByRole('radiogroup', { name: 'Bring in messages' });
      expect(mark.compareDocumentPosition(field) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
      expect(field).toHaveAccessibleDescription(/^Optional\. Mail from it counts as yours/);
    });

    it.each([
      { situation: 'left empty, Connect carries none', typed: null, carries: 'none' },
      { situation: 'with an alias, Connect carries it trimmed', typed: '  cockpit@conselit.be ', carries: 'cockpit@conselit.be' },
    ])('$situation', async ({ typed, carries }) => {
      const leaving = leavingTo();
      showWindow();
      await userEvent.click(await screen.findByRole('button', { name: 'Connect Outlook' }));
      const asked = await screen.findByRole('dialog', { name: 'Connect Outlook' });
      if (typed !== null) await userEvent.type(within(asked).getByRole('textbox', { name: ALIAS }), typed);

      await userEvent.click(within(asked).getByRole('button', { name: 'Connect' }));

      expect(leaving).toHaveBeenCalledWith(
        `/v1/workspaces/ws-work/connections/outlook/connect?choice=flag&dueInDays=none&${new URLSearchParams({ ownAlias: carries })}`,
      );
    });

    it('Connect with an alias that is not an email address is refused beside the field, and goes nowhere', async () => {
      const leaving = leavingTo();
      showWindow();
      await userEvent.click(await screen.findByRole('button', { name: 'Connect Outlook' }));
      const asked = await screen.findByRole('dialog', { name: 'Connect Outlook' });
      await userEvent.type(within(asked).getByRole('textbox', { name: ALIAS }), 'my alias');

      await userEvent.click(within(asked).getByRole('button', { name: 'Connect' }));

      expect(within(asked).getByRole('alert')).toHaveTextContent(REFUSED);
      expect(leaving).not.toHaveBeenCalled();
    });

    it('asks no alias of Gmail', async () => {
      const leaving = leavingTo();
      showWindow();
      await userEvent.click(await screen.findByRole('button', { name: 'Connect Gmail' }));
      const asked = await screen.findByRole('dialog', { name: 'Connect Gmail' });

      expect(within(asked).queryByRole('textbox', { name: ALIAS })).toBeNull();
      await userEvent.click(within(asked).getByRole('button', { name: 'Connect' }));
      expect(leaving).toHaveBeenCalledWith('/v1/workspaces/ws-work/connections/gmail/connect?choice=flag&dueInDays=none');
    });

    it('drops a trip the first run on a phone started and never came back from, so this Connect comes back to Settings', async () => {
      const leaving = leavingTo();
      sessionStorage.setItem('cockpit-tour-trip', JSON.stringify({ connectorId: 'outlook', choice: 'flag', at: 0 }));
      showWindow();
      await userEvent.click(await screen.findByRole('button', { name: 'Connect Gmail' }));
      await userEvent.click(within(await screen.findByRole('dialog', { name: 'Connect Gmail' })).getByRole('button', { name: 'Connect' }));

      expect(leaving).toHaveBeenCalled();
      expect(sessionStorage.getItem('cockpit-tour-trip')).toBeNull();
    });

    it('Reconnect starts at the alias the row holds', async () => {
      const leaving = leavingTo();
      held.sourceAccounts = [{ ...MAIL, ownAlias: 'cockpit@conselit.be', failingBecause: 'Microsoft no longer accepts the sign-in.' }];
      showWindow();

      await userEvent.click(await screen.findByRole('button', { name: 'Actions for Ada’s mail' }));
      await userEvent.click(await screen.findByRole('menuitem', { name: 'Reconnect' }));
      const asked = await screen.findByRole('dialog', { name: 'Connect Outlook' });
      expect(within(asked).getByRole('textbox', { name: ALIAS })).toHaveValue('cockpit@conselit.be');
      await userEvent.click(within(asked).getByRole('button', { name: 'Connect' }));

      expect(leaving).toHaveBeenCalledWith(
        '/v1/workspaces/ws-work/connections/outlook/connect?choice=flag&dueInDays=none&ownAlias=cockpit%40conselit.be',
      );
    });

    it.each([
      { situation: 'opened with none, Save with nothing changed sends nothing', held: null, typed: null, sends: undefined },
      { situation: 'opened with an alias, Save with nothing changed sends nothing', held: 'cockpit@conselit.be', typed: null, sends: undefined },
      { situation: 'an alias typed, it sends it for this workspace and this row', held: null, typed: 'cockpit@conselit.be', sends: 'cockpit@conselit.be' },
      { situation: 'the alias changed, it sends the new one', held: 'old@conselit.be', typed: 'cockpit@conselit.be', sends: 'cockpit@conselit.be' },
      { situation: 'the alias cleared, it sends none', held: 'cockpit@conselit.be', typed: '', sends: null },
    ])('Change…, $situation', async ({ held: alias, typed, sends }) => {
      held.sourceAccounts = [{ ...MAIL, ownAlias: alias }];
      showWindow();
      const changing = await change('Ada’s mail');
      const field = within(changing).getByRole('textbox', { name: ALIAS });
      expect(field).toHaveValue(alias ?? '');
      if (typed !== null) {
        await userEvent.clear(field);
        if (typed !== '') await userEvent.type(field, typed);
      }

      await userEvent.click(within(changing).getByRole('button', { name: 'Save' }));

      if (sends === undefined) expect(sent).not.toHaveBeenCalled();
      else {
        expect(sent).toHaveBeenCalledTimes(1);
        expect(sent.mock.calls[0]![0]).toMatchObject({
          name: 'set_connection_own_alias',
          payload: { workspaceId: 'ws-work', sourceAccountId: 'account-mail', ownAlias: sends },
        });
      }
      await waitFor(() => expect(screen.queryByRole('dialog', { name: 'Change Ada’s mail' })).toBeNull());
    });

    it('Save with an alias that is not an email address is refused beside the field, sends nothing and keeps the form open', async () => {
      held.sourceAccounts = [{ ...MAIL, ownAlias: null }];
      showWindow();
      const changing = await change('Ada’s mail');
      await userEvent.type(within(changing).getByRole('textbox', { name: ALIAS }), 'cockpit@');

      await userEvent.click(within(changing).getByRole('button', { name: 'Save' }));

      expect(within(changing).getByRole('alert')).toHaveTextContent(REFUSED);
      expect(sent).not.toHaveBeenCalled();
      expect(screen.getByRole('dialog', { name: 'Change Ada’s mail' })).toBeInTheDocument();
    });

    it.each([
      { situation: 'a card holding an alias names it', alias: 'cockpit@conselit.be', chip: 'Alias cockpit@conselit.be' },
      { situation: 'a card holding none says nothing of it', alias: null, chip: null },
    ])('$situation', async ({ alias, chip }) => {
      held.sourceAccounts = [{ ...MAIL, ownAlias: alias }];

      showWindow();

      expect(await screen.findByText('Flagged')).toBeInTheDocument();
      expect(screen.queryByText(/^Alias /)?.textContent ?? null).toBe(chip);
    });
  });

  /** "Switch Gmail onto the generic host, and take it out of the core", issue 944. */
  describe('a failing connection says why, and its row offers Reconnect, which signs in again under the choice it holds', () => {
    const GMAIL_CARD = {
      id: 'gmail',
      displayName: 'Gmail',
      cardText: 'Sign in with Google.',
      asksFirst: true,
      choice: {
        question: 'Bring in conversations',
        options: [
          { value: 'label', label: 'Labelled Cockpit' },
          { value: 'star', label: 'Starred (flagged in Outlook)' },
        ],
      },
    };
    const ANNA: SourceAccount = {
      ...ADA,
      id: 'account-anna',
      connectorId: 'gmail',
      displayName: 'anna@example.com',
      failingBecause: 'Gmail connects a new way now. Reconnect it to carry on.',
    };

    beforeEach(() => {
      held.registry = [TEAMS_CARD, GMAIL_CARD];
    });

    it.each([
      {
        situation: 'a row that made no choice starts the question at the first option',
        account: ANNA,
        starts: 'Labelled Cockpit',
        leaves: '/v1/workspaces/ws-work/connections/gmail/connect?choice=label',
      },
      {
        situation: 'a row that made one starts the question at it',
        account: { ...ANNA, follows: 'star', followsLabel: 'Starred (flagged in Outlook)' },
        starts: 'Starred (flagged in Outlook)',
        leaves: '/v1/workspaces/ws-work/connections/gmail/connect?choice=star',
      },
    ])('$situation', async ({ account, starts, leaves }) => {
      const leaving = vi.fn();
      vi.spyOn(window, 'location', 'get').mockReturnValue({ assign: leaving } as unknown as Location);
      held.sourceAccounts = [account];
      showWindow();

      expect(await screen.findByText(ANNA.failingBecause!)).toBeInTheDocument();
      await userEvent.click(screen.getByRole('button', { name: 'Actions for anna@example.com' }));
      await userEvent.click(await screen.findByRole('menuitem', { name: 'Reconnect' }));
      const asked = await screen.findByRole('dialog', { name: 'Connect Gmail' });
      expect(within(asked).getByRole('radio', { name: starts })).toBeChecked();
      expect(leaving).not.toHaveBeenCalled();
      await userEvent.click(within(asked).getByRole('button', { name: 'Connect' }));

      expect(leaving).toHaveBeenCalledWith(leaves);
    });

    it('a failing row of a connector that asks nothing leaves for its sign-in at once', async () => {
      const leaving = vi.fn();
      vi.spyOn(window, 'location', 'get').mockReturnValue({ assign: leaving } as unknown as Location);
      held.sourceAccounts = [{ ...ADA, failingBecause: 'Microsoft no longer accepts the sign-in.' }];
      showWindow();

      await userEvent.click(await screen.findByRole('button', { name: 'Actions for Ada Lovelace' }));
      await userEvent.click(await screen.findByRole('menuitem', { name: 'Reconnect' }));

      expect(leaving).toHaveBeenCalledWith('/v1/workspaces/ws-work/connections/teams/connect');
    });

    it.each([
      { situation: 'a row that is not failing', account: { ...ANNA, failingBecause: null } },
      { situation: 'a failing row of a source this environment cannot sign in to', account: { ...ANNA, connectorId: 'outlook' } },
    ])('offers no Reconnect on $situation', async ({ account }) => {
      held.sourceAccounts = [account];
      showWindow();

      await userEvent.click(await screen.findByRole('button', { name: `Actions for ${account.displayName}` }));

      expect(screen.getByRole('menuitem', { name: 'Disconnect' })).toBeInTheDocument();
      expect(screen.queryByRole('menuitem', { name: 'Reconnect' })).toBeNull();
    });
  });

  describe('disconnecting asks first, and sends a disconnect for this workspace', () => {
    it('asks before anything is sent', async () => {
      held.sourceAccounts = [ADA];
      showWindow();

      await userEvent.click(await screen.findByRole('button', { name: 'Actions for Ada Lovelace' }));
      await userEvent.click(await screen.findByRole('menuitem', { name: 'Disconnect' }));

      expect(await screen.findByText(/Disconnect Ada Lovelace\?/)).toBeInTheDocument();
      expect(sent).not.toHaveBeenCalled();
    });

    it('sends it for this workspace and this account once the question is answered', async () => {
      held.sourceAccounts = [ADA];
      showWindow();

      await userEvent.click(await screen.findByRole('button', { name: 'Actions for Ada Lovelace' }));
      await userEvent.click(await screen.findByRole('menuitem', { name: 'Disconnect' }));
      await userEvent.click(
        await screen.findByRole('button', { name: 'Yes, disconnect Ada Lovelace' }),
      );

      await waitFor(() => expect(sent).toHaveBeenCalledTimes(1));
      expect(sent.mock.calls[0]![0]).toMatchObject({
        name: 'disconnect_source_account',
        payload: { workspaceId: 'ws-work', sourceAccountId: 'account-ada' },
      });
    });
  });

  describe('the guest is offered no way to connect, disconnect or test, only how to connect their own', () => {
    it('says to sign in with Google in place of every Connect', async () => {
      showWindow(undefined, true);

      await screen.findByText(/Nothing connected yet/);
      expect(screen.getAllByText('Sign in with Google to connect your own')).toHaveLength(1);
      expect(screen.queryByRole('button', { name: /^Connect / })).toBeNull();
    });

    it('offers nothing to do to a connection the guest is shown', async () => {
      held.sourceAccounts = [ADA];

      showWindow(undefined, true);

      expect(await screen.findByText('Ada Lovelace')).toBeInTheDocument();
      expect(screen.queryByRole('button', { name: /^Actions for / })).toBeNull();
    });

    it('still offers a named person Connect', async () => {
      showWindow();

      expect(await screen.findByRole('button', { name: 'Connect Microsoft Teams' })).toBeInTheDocument();
      expect(screen.queryByText('Sign in with Google to connect your own')).toBeNull();
    });
  });

  describe('the window lists what is connected, then what can be added', () => {
    it('offers Teams to add when nothing is connected, and no Claude Code routine', async () => {
      showWindow();

      expect(await screen.findByText(/Nothing connected yet/)).toBeInTheDocument();
      // Nothing is connected, so each connector's name appears exactly once -
      // on its own Add-a-connection row.
      expect(await screen.findByText('Microsoft Teams')).toBeInTheDocument();
      expect(screen.getByRole('button', { name: 'Connect Microsoft Teams' })).toBeInTheDocument();
      expect(screen.queryByRole('button', { name: 'Connect Claude Code' })).toBeNull();
    });

    it('draws one card per registered connector, named and described as its manifest gives, and none for one the registry lacks', async () => {
      held.registry = [{ id: 'notion', displayName: 'Notion', cardText: 'Pages arrive as items.', asksFirst: false }];

      showWindow();

      expect(await screen.findByRole('button', { name: 'Connect Notion' })).toBeInTheDocument();
      expect(screen.getByText('Pages arrive as items.')).toBeInTheDocument();
      expect(screen.queryByRole('button', { name: 'Connect Microsoft Teams' })).toBeNull();
      // No source is drawn that the registry does not hold.
      expect(screen.queryByRole('button', { name: 'Connect Gmail' })).toBeNull();
    });

    it('shows Teams’ card with its manifest’s text', async () => {
      showWindow();

      expect(await screen.findByText(TEAMS_CARD.cardText)).toBeInTheDocument();
    });
  });

  describe('the Workspace panel holds the picker in its header, and what the workspace has in its body', () => {
    it('draws the picker in the header, and the count and the connections under it', async () => {
      held.sourceAccounts = [ADA];
      showWindow(undefined, false, undefined, <select aria-label="Workspace" defaultValue="work"><option value="work">Work</option></select>);

      const panel = await screen.findByRole('group', { name: 'Workspace' });
      expect(within(panel).getByRole('combobox', { name: 'Workspace' })).toBeInTheDocument();
      expect(await within(panel).findByText(ADA.displayName)).toBeInTheDocument();
      expect(within(panel).getByText('connected')).toBeInTheDocument();
    });

    it('lists what can be added as one row per source, its name over its sentence, each with its own Connect', async () => {
      held.registry = [TEAMS_CARD, { id: 'notion', displayName: 'Notion', cardText: 'Pages arrive as items.', asksFirst: false }];
      showWindow();

      const panel = await screen.findByRole('group', { name: 'Workspace' });
      expect(await within(panel).findByRole('heading', { name: 'Add a connection' })).toBeInTheDocument();
      for (const card of [TEAMS_CARD, { displayName: 'Notion', cardText: 'Pages arrive as items.' }]) {
        const row = within(panel).getByRole('button', { name: `Connect ${card.displayName}` }).parentElement!;
        expect(within(row).getByText(card.displayName)).toBeInTheDocument();
        expect(within(row).getByText(card.cardText)).toBeInTheDocument();
      }
    });
  });
});

/** "Get an Email to Cockpit address, and receive mail at it", issue 1466: what the panel itself does is EmailToCockpit.test.tsx's. */
describe('Email to Cockpit', () => {
  describe('the Your account panel heads Connections where the environment receives mail, and is absent where it receives none', () => {
    it('draws Your account above the Workspace panel', async () => {
      held.emailToCockpit = { domain: 'in.cockpit.example', localPart: null };
      showWindow();

      const account = await screen.findByRole('group', { name: 'Your account' });
      const workspace = screen.getByRole('group', { name: 'Workspace' });
      expect(within(account).getByRole('button', { name: 'Get an address' })).toBeVisible();
      expect(account.compareDocumentPosition(workspace) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    });

    it('draws no Your account panel where the environment receives no mail', async () => {
      showWindow();

      // Once the cards are drawn, the Workspace's copy has long been read.
      await screen.findByRole('heading', { name: 'Add a connection' });
      expect(screen.queryByRole('group', { name: 'Your account' })).toBeNull();
    });
  });
});

/** "Connect a phone in Settings by confirming a code texted to it", issue 1335. */
describe('Connector management', () => {
  const TEXT_MESSAGES_CARD = {
    id: 'twilio',
    displayName: 'Text messages',
    cardText: 'Text a note to Cockpit from your phone.',
    asksFirst: false,
    textedCode: { textTo: '+32460000000' },
  };
  const PHONE: SourceAccount = {
    id: 'account-phone',
    connectorId: 'twilio',
    displayName: '+32470123456',
    connectedAt: '2026-10-20T09:00:00.000Z',
    lastTestedAt: '2026-10-20T09:00:00.000Z',
    failingBecause: null,
    filesByName: false,
    dueInDays: null,
    granted: null,
    ownAlias: null,
  };

  beforeEach(() => {
    held.registry = [TEAMS_CARD, TEXT_MESSAGES_CARD];
    // What one Item of the source is called, which the connected row must not borrow (issue 1336).
    held.sourceNames = { teams: 'Microsoft Teams', twilio: 'Text message' };
  });

  /** Opens the form from the card and types a number into it. */
  async function typeANumber(number = '0470 12 34 56') {
    await userEvent.click(await screen.findByRole('button', { name: 'Connect Text messages' }));
    await userEvent.type(await screen.findByLabelText('Mobile number'), number);
  }

  describe('the Text messages entry goes from number to code to connected', () => {
    it('asks for a number rather than leaving, and shows the code field once a code is sent', async () => {
      const leaving = vi.fn();
      vi.spyOn(window, 'location', 'get').mockReturnValue({ assign: leaving } as unknown as Location);
      showWindow();
      await typeANumber();
      expect(screen.queryByLabelText('Code')).toBeNull();

      await userEvent.click(screen.getByRole('button', { name: 'Send code' }));

      expect(await screen.findByLabelText('Code')).toBeInTheDocument();
      expect(held.phone.sent).toEqual([{ which: 'code', json: { number: '0470 12 34 56' } }]);
      expect(leaving).not.toHaveBeenCalled();
    });

    it('lists the number with the Cockpit number to text once the code is confirmed', async () => {
      held.phone.confirm.connects = PHONE;
      showWindow();
      await typeANumber();
      await userEvent.click(screen.getByRole('button', { name: 'Send code' }));
      await userEvent.type(await screen.findByLabelText('Code'), '123456');

      await userEvent.click(screen.getByRole('button', { name: 'Confirm' }));

      expect(await screen.findByText(/is connected\. Text \+32460000000/)).toBeInTheDocument();
      expect(held.phone.sent.at(-1)).toEqual({
        which: 'confirm',
        json: { number: '0470 12 34 56', code: '123456' },
      });
      await userEvent.click(screen.getByRole('button', { name: 'Done' }));
      expect(await screen.findByText('+32470123456')).toBeInTheDocument();
      expect(screen.getByText('Text messages')).toBeInTheDocument();
      expect(screen.getByText('Text +32460000000 to add a note')).toBeInTheDocument();
    });

    it.each([
      {
        situation: 'a number the server refuses',
        arrange: () => {
          held.phone.code = { status: 400, body: { error: 'Only Belgian mobile numbers can be connected, like +32 470 12 34 56.' } };
        },
        says: 'Only Belgian mobile numbers can be connected, like +32 470 12 34 56.',
        codeField: false,
      },
      {
        situation: 'an hour’s codes already asked for',
        arrange: () => {
          held.phone.code = { status: 429, body: { error: 'Too many codes were asked for in the last hour. Try again later.' } };
        },
        says: 'Too many codes were asked for in the last hour. Try again later.',
        codeField: false,
      },
      {
        situation: 'Twilio failing to send',
        arrange: () => {
          held.phone.code = { status: 502, body: { error: 'Twilio could not be reached. Try again shortly.' } };
        },
        says: 'Twilio could not be reached. Try again shortly.',
        codeField: false,
      },
      {
        situation: 'a code the server refuses',
        arrange: () => {
          held.phone.confirm = { status: 400, body: { error: 'That is not the code. Check it and try again.' }, connects: null };
        },
        says: 'That is not the code. Check it and try again.',
        codeField: true,
      },
      {
        situation: 'Twilio unreachable on Confirm',
        arrange: () => {
          held.phone.confirm = { status: 502, body: { error: 'Twilio could not be reached. Try again shortly.' }, connects: null };
        },
        says: 'Twilio could not be reached. Try again shortly.',
        codeField: true,
      },
      {
        situation: 'a server that cannot be reached at all',
        arrange: () => {
          held.phone.unreachable = true;
        },
        says: 'That did not reach the server. Try again.',
        codeField: false,
      },
    ])('says $situation under the field, with the number and code kept as typed', async ({ arrange, says, codeField }) => {
      showWindow();
      await typeANumber('0471 99 99 99');
      if (codeField) {
        await userEvent.click(screen.getByRole('button', { name: 'Send code' }));
        await userEvent.type(await screen.findByLabelText('Code'), '654321');
      }
      arrange();

      await userEvent.click(screen.getByRole('button', { name: codeField ? 'Confirm' : 'Send code' }));

      expect(await screen.findByRole('alert')).toHaveTextContent(says);
      expect(screen.getByLabelText('Mobile number')).toHaveValue('0471 99 99 99');
      if (codeField) expect(screen.getByLabelText('Code')).toHaveValue('654321');
      expect(screen.queryByText(/is connected\./)).toBeNull();
    });

    it('offers a connected phone Disconnect and nothing that signs in again', async () => {
      held.sourceAccounts = [PHONE];
      showWindow();

      await userEvent.click(await screen.findByRole('button', { name: 'Actions for +32470123456' }));

      expect(await screen.findByRole('menuitem', { name: 'Disconnect' })).toBeInTheDocument();
      expect(screen.queryByRole('menuitem', { name: 'Reconnect' })).toBeNull();
      expect(screen.queryByRole('menuitem', { name: 'Change…' })).toBeNull();
    });

    it('asks about forgetting the number, not a sign-in, before disconnecting a phone', async () => {
      held.sourceAccounts = [PHONE];
      showWindow();

      await userEvent.click(await screen.findByRole('button', { name: 'Actions for +32470123456' }));
      await userEvent.click(await screen.findByRole('menuitem', { name: 'Disconnect' }));

      expect(await screen.findByText('Disconnect +32470123456? Cockpit forgets the number.')).toBeInTheDocument();
    });

    it('offers no Text messages where the environment has not configured it', async () => {
      held.registry = [TEAMS_CARD];

      showWindow();

      expect(await screen.findByRole('button', { name: 'Connect Microsoft Teams' })).toBeInTheDocument();
      expect(screen.queryByRole('button', { name: 'Connect Text messages' })).toBeNull();
    });
  });
});

/** "See when a pulled connection was checked, and why it failed, from its row's History…", issue 1140. */
describe('Connector management', () => {
  const ANNA: SourceAccount = {
    id: 'account-anna',
    connectorId: 'gmail',
    displayName: 'anna@example.com',
    connectedAt: '2026-10-01T09:00:00.000Z',
    lastTestedAt: '2026-10-16T12:20:00.000Z',
    filesByName: false,
    dueInDays: null,
    granted: null,
    ownAlias: null,
    failingBecause: null,
    keepsHistory: true,
    pulled: true,
  };
  /** A Teams connection: the source pushes to it, so it keeps a history and has nothing to check (issue 1144). */
  const PUSHED: SourceAccount = { ...ADA, keepsHistory: true };
  /** A moment of the day, in this machine's own time, as the view reads it. */
  const at = (day: number, hour: number, minute: number) => new Date(2026, 9, day, hour, minute).toISOString();
  const none = { count: 0, items: [] as { id: string; title: string | null; dismissed: boolean }[] };
  const didNothing = { broughtIn: none, closed: none, sentBack: none, refused: none };
  const line = (over: Record<string, unknown>) => ({
    id: crypto.randomUUID(),
    outcome: 'worked',
    reason: 'scheduled',
    message: null,
    messageCut: false,
    status: null,
    count: 1,
    firstAt: at(16, 9, 5),
    lastAt: at(16, 9, 5),
    did: didNothing,
    startedAt: null,
    ...over,
  });

  async function openHistory(account: SourceAccount = ANNA) {
    await userEvent.click(await screen.findByRole('button', { name: `Actions for ${account.displayName}` }));
    await userEvent.click(await screen.findByRole('menuitem', { name: 'History…' }));
    return screen.findByRole('region', { name: `History of ${account.displayName}` });
  }

  describe('History… is on the menu of a connection that keeps a history, and a failing card’s reason opens it', () => {
    it.each([
      { situation: 'a connected Gmail row', account: ANNA, offered: true },
      { situation: 'a connected Outlook row', account: { ...ANNA, connectorId: 'outlook' }, offered: true },
      { situation: 'a Teams row, which pushes and keeps a history', account: PUSHED, offered: true },
      { situation: 'a row of a connector that keeps none', account: ADA, offered: false },
    ])('$situation', async ({ account, offered }) => {
      held.sourceAccounts = [account];
      showWindow();

      await userEvent.click(await screen.findByRole('button', { name: `Actions for ${account.displayName}` }));

      expect(await screen.findByRole('menuitem', { name: 'Disconnect' })).toBeInTheDocument();
      expect(screen.queryByRole('menuitem', { name: 'History…' }) !== null).toBe(offered);
    });

    it('opens the history of a failing card from its reason', async () => {
      held.sourceAccounts = [{ ...ANNA, failingBecause: 'Google refused the sign-in' }];
      showWindow();

      await userEvent.click(await screen.findByRole('button', { name: 'Google refused the sign-in' }));

      expect(await screen.findByRole('region', { name: 'History of anna@example.com' })).toBeInTheDocument();
      expect(held.historyAskedFor).toEqual(['account-anna']);
    });

    it('goes back to the Connections of the same workspace with ‹ Connections', async () => {
      held.sourceAccounts = [ANNA];
      showWindow();
      await openHistory();
      expect(screen.queryByRole('button', { name: 'Add connection' })).toBeNull();

      await userEvent.click(screen.getByRole('button', { name: '‹ Connections' }));

      expect(await screen.findByRole('button', { name: 'Add connection' })).toBeInTheDocument();
      expect(screen.getByRole('button', { name: 'Actions for anna@example.com' })).toBeInTheDocument();
      expect(screen.queryByRole('region', { name: /^History of/ })).toBeNull();
    });
  });

  describe('a connection the Inbox’s ↻ named as failed opens on its history', () => {
    it('draws that connection’s history in place of the list, once its row has been read', async () => {
      held.sourceAccounts = [ADA, ANNA];
      showWindow(undefined, false, undefined, undefined, ANNA.id);

      expect(await screen.findByRole('region', { name: `History of ${ANNA.displayName}` })).toBeInTheDocument();
      expect(held.historyAskedFor).toEqual([ANNA.id]);
    });
  });

  describe('Check now is on the menu and at the head of the history of a connection that keeps one, and nowhere else', () => {
    it.each([
      { situation: 'a connected Gmail row', account: ANNA, offered: true },
      { situation: 'a connected Outlook row', account: { ...ANNA, connectorId: 'outlook' }, offered: true },
      { situation: 'a Teams row, which is pushed to and has nothing to check', account: PUSHED, offered: false },
      { situation: 'a row of a connector that keeps no history', account: ADA, offered: false },
    ])('$situation', async ({ account, offered }) => {
      held.sourceAccounts = [account];
      showWindow();

      await userEvent.click(await screen.findByRole('button', { name: `Actions for ${account.displayName}` }));

      expect(await screen.findByRole('menuitem', { name: 'Disconnect' })).toBeInTheDocument();
      expect(screen.queryByRole('menuitem', { name: 'Check now' }) !== null).toBe(offered);
    });

    it('has no Check now at the head of a pushed connection’s history', async () => {
      held.sourceAccounts = [PUSHED];
      showWindow();

      const history = await openHistory(PUSHED);

      expect(within(history).queryByRole('button', { name: 'Check now' })).toBeNull();
      expect(await within(history).findByText('Nothing delivered yet.')).toBeInTheDocument();
    });

    it('asks for the check of the row it was pressed on, and says so on the list', async () => {
      held.sourceAccounts = [ANNA];
      showWindow();

      await userEvent.click(await screen.findByRole('button', { name: 'Actions for anna@example.com' }));
      await userEvent.click(await screen.findByRole('menuitem', { name: 'Check now' }));

      expect(checkedNow).toEqual(['account-anna']);
      expect(await screen.findByRole('status')).toHaveTextContent('Checking anna@example.com now.');
    });

    it('asks for the check from the head of the history it is open on, and says so there', async () => {
      held.sourceAccounts = [ANNA];
      showWindow();
      const history = await openHistory();

      await userEvent.click(within(history).getByRole('button', { name: 'Check now' }));

      expect(checkedNow).toEqual(['account-anna']);
      expect(await within(history).findByRole('status')).toHaveTextContent('Checking anna@example.com now.');
    });

    it('says when the request did not reach the server', async () => {
      checkNowReaches = false;
      held.sourceAccounts = [ANNA];
      showWindow();
      const history = await openHistory();

      await userEvent.click(within(history).getByRole('button', { name: 'Check now' }));

      expect(await within(history).findByRole('alert')).toHaveTextContent('That did not reach the server. Try again.');
    });
  });

  describe('the note at Check now ends when the check it asked for ends, on the list and on the history', () => {
    /** The check's line arriving: written by its end, and announced over the stream, which reads the history again. */
    async function theCheckEnds(over: Record<string, unknown>) {
      held.history = [line({ reason: 'check-now', firstAt: '2026-10-16T12:00:05.000Z', lastAt: '2026-10-16T12:00:05.000Z', ...over }), ...held.history];
      await client.invalidateQueries({ queryKey: ['connectionHistory', 'ws-work', 'account-anna'] });
    }

    const places = [
      {
        where: 'the list',
        press: async () => {
          await userEvent.click(await screen.findByRole('button', { name: 'Actions for anna@example.com' }));
          await userEvent.click(await screen.findByRole('menuitem', { name: 'Check now' }));
          return document.body;
        },
      },
      {
        where: 'the history',
        press: async () => {
          const history = await openHistory();
          await userEvent.click(within(history).getByRole('button', { name: 'Check now' }));
          return history;
        },
      },
    ];

    it.each(places)('says Checked just now on $where once the check worked', async ({ press }) => {
      held.sourceAccounts = [ANNA];
      // A check that ended before the press says nothing of this one.
      held.history = [line({ lastAt: '2026-10-16T11:55:00.000Z', firstAt: '2026-10-16T11:55:00.000Z' })];
      showWindow();
      const place = await press();
      expect(await within(place).findByRole('status')).toHaveTextContent('Checking anna@example.com now.');

      await theCheckEnds({});

      await waitFor(() => expect(within(place).getByRole('status')).toHaveTextContent('Checked anna@example.com just now.'));
    });

    it.each(places)('says why on $where once the check failed', async ({ press }) => {
      held.sourceAccounts = [ANNA];
      showWindow();
      const place = await press();

      await theCheckEnds({ outcome: 'failed', message: 'Gmail did not answer.' });

      expect(await within(place).findByRole('alert')).toHaveTextContent('Checking anna@example.com failed: Gmail did not answer.');
    });

    it.each([
      { finds: 'running' as const, says: 'A check of anna@example.com was already running. Waiting for it to end.' },
      { finds: 'already queued' as const, says: 'A check of anna@example.com was already waiting to run. Waiting for it to end.' },
    ])('says on the list when the press found a check $finds, and still ends with it', async ({ finds, says }) => {
      held.sourceAccounts = [ANNA];
      pressFinds = finds;
      showWindow();
      const place = await places[0]!.press();
      expect(await within(place).findByRole('status')).toHaveTextContent(says);

      await theCheckEnds({});

      await waitFor(() => expect(within(place).getByRole('status')).toHaveTextContent('Checked anna@example.com just now.'));
    });

    describe('a check with nothing back after a minute', () => {
      beforeEach(() => {
        // The clock runs on its own, so the reads and the clicks still settle; the minute is skipped.
        vi.useFakeTimers({ shouldAdvanceTime: true });
      });
      afterEach(() => {
        vi.useRealTimers();
      });

      it.each(places)('says on $where that it is taking long, and by when a stopped check starts again', async ({ press }) => {
        held.sourceAccounts = [ANNA];
        showWindow();
        const place = await press();
        expect(await within(place).findByRole('status')).toHaveTextContent('Checking anna@example.com now.');

        await vi.advanceTimersByTimeAsync(60_000);

        const retried = timeOfDayLabel(Date.parse(pressedAt) + 10 * 60_000);
        expect(await within(place).findByRole('alert')).toHaveTextContent(
          `Still checking anna@example.com: nothing back after a minute. If the check has stopped, Cockpit starts another by ${retried}.`,
        );
      });

      it('still says Checked just now once the slow check ends', async () => {
        held.sourceAccounts = [ANNA];
        showWindow();
        const place = await places[0]!.press();
        await vi.advanceTimersByTimeAsync(60_000);
        await within(place).findByRole('alert');

        await theCheckEnds({});

        await waitFor(() => expect(within(place).getByRole('status')).toHaveTextContent('Checked anna@example.com just now.'));
      });
    });
  });

  describe('a connection’s history is grouped by day, newest first, and says each outcome in words', () => {
    beforeEach(() => {
      // Only the clock, so the reads still settle on their own.
      vi.useFakeTimers({ toFake: ['Date'] });
      vi.setSystemTime(new Date(2026, 9, 16, 14, 0));
      held.sourceAccounts = [ANNA];
    });
    afterEach(() => {
      vi.useRealTimers();
    });

    it('heads today’s lines Today and yesterday’s Yesterday', async () => {
      held.history = [line({ lastAt: at(16, 9, 5), firstAt: at(16, 9, 5) }), line({ lastAt: at(15, 22, 0), firstAt: at(15, 22, 0) })];
      showWindow();
      const history = await openHistory();

      expect(within(history).getAllByRole('heading', { level: 4 }).map((h) => h.textContent)).toEqual(['Today', 'Yesterday']);
      expect(within(within(history).getByRole('region', { name: 'Yesterday' })).getByText('Scheduled check · finished · worked')).toBeInTheDocument();
    });

    it('names the year of a day from another year, and keeps the same date a year apart as two days', async () => {
      const lastYear = new Date(2025, 9, 5, 9, 0).toISOString();
      const yearBefore = new Date(2024, 9, 5, 9, 0).toISOString();
      held.history = [
        line({ firstAt: lastYear, lastAt: lastYear }),
        line({ outcome: 'failed', message: 'unavailable', firstAt: yearBefore, lastAt: yearBefore }),
      ];
      showWindow();
      const history = await openHistory();

      const headings = within(history).getAllByRole('heading', { level: 4 }).map((h) => h.textContent!);
      expect(headings).toHaveLength(2);
      expect(headings[0]).toContain('2025');
      expect(headings[1]).toContain('2024');
    });

    it.each([
      {
        situation: 'a single check that worked, with why it ran',
        held: line({ reason: 'follow-up' }),
        says: 'Follow-up check · finished · worked',
        detail: null,
      },
      {
        situation: 'a single check a person asked for',
        held: line({ reason: 'check-now' }),
        says: 'Manual check · finished · worked',
        detail: null,
      },
      {
        situation: 'a single check with its start, ending when it finished and how long it took (issue 1725)',
        held: line({ reason: 'check-now', startedAt: new Date(new Date(at(16, 9, 5)).getTime() - 3000).toISOString() }),
        says: 'Manual check · finished in 3 s · worked',
        detail: null,
      },
      {
        situation: 'a folded quiet line, with its span',
        held: line({ count: 40, firstAt: at(16, 9, 5), lastAt: at(16, 12, 20) }),
        says: 'Checked 40 times, nothing new',
        detail: null,
        span: true,
      },
      {
        situation: 'a single failure, with why it ran and its message',
        held: line({ outcome: 'failed', message: 'unavailable' }),
        says: 'Scheduled check · failed',
        detail: ' · unavailable',
      },
      {
        situation: 'a folded failure, with its span and message',
        held: line({ outcome: 'failed', message: 'unavailable', count: 41, firstAt: at(16, 8, 50), lastAt: at(16, 12, 10) }),
        says: 'Failed 41 times',
        detail: ' · unavailable',
        span: true,
      },
      {
        situation: 'a failure whose message was cut, marked so',
        held: line({ outcome: 'failed', message: 'a long story', messageCut: true }),
        says: 'Scheduled check · failed',
        detail: ' · a long story…',
      },
      {
        situation: 'a failure with a status and a message, the status first',
        held: line({ outcome: 'failed', message: 'unavailable', status: 503 }),
        says: 'Scheduled check · failed',
        detail: ' · HTTP 503 · unavailable',
      },
      {
        situation: 'a failure with a status and no message, the status alone',
        held: line({ outcome: 'failed', status: 403 }),
        says: 'Scheduled check · failed',
        detail: ' · HTTP 403',
      },
      {
        situation: 'a failure that said nothing',
        held: line({ outcome: 'failed', reason: 'a reason from a later release' }),
        says: 'failed',
        detail: null,
      },
    ])('$situation', async ({ held: one, says, detail, span }) => {
      held.history = [one];
      showWindow();
      const history = await openHistory();

      const shown = within(history).getByText(says);
      const row = shown.closest('li')!;
      expect(row.textContent).toBe(`${row.firstChild!.textContent}${says}${detail ?? ''}`);
      expect(row.firstChild!.textContent!.includes('–')).toBe(span === true);
    });

    it('lists what a check did, each Item named and opening its form, a dismissed one and one not held left unopenable', async () => {
      held.history = [
        line({
          did: {
            ...didNothing,
            broughtIn: { count: 2, items: [{ id: 'item-1', title: 'Invoice 2026-118 from Acme', dismissed: false }, { id: 'item-2', title: 'Re: Q4 planning', dismissed: false }] },
            sentBack: { count: 1, items: [{ id: 'item-3', title: 'Lunch on Thursday?', dismissed: true }] },
            refused: { count: 1, items: [{ id: 'item-4', title: null, dismissed: false }] },
          },
        }),
      ];
      showWindow();
      const history = await openHistory();

      const row = within(history).getByText('Scheduled check · finished · worked').closest('li')!;
      expect(row.textContent).toContain('Scheduled check · finished · worked · Brought in 2, Sent back 1, Refused 1');
      expect(row.textContent).toContain('New: Invoice 2026-118 from Acme, Re: Q4 planning');
      expect(row.textContent).toContain('Sent back: Lunch on Thursday? (dismissed)');
      expect(row.textContent).toContain('Refused: an Item no longer in Cockpit');
      await userEvent.click(within(row).getByRole('button', { name: 'Re: Q4 planning' }));
      expect(held.opened).toEqual(['item-2']);
      expect(within(row).queryByRole('button', { name: 'an Item no longer in Cockpit' })).toBeNull();
      expect(within(row).queryByRole('button', { name: /Lunch on Thursday/ })).toBeNull();
    });

    it('says how many more a count holds than the Items the line names', async () => {
      held.history = [
        line({ did: { ...didNothing, closed: { count: 60, items: [{ id: 'item-1', title: 'One', dismissed: false }] } } }),
      ];
      showWindow();
      const history = await openHistory();

      expect(within(history).getByText('Scheduled check · finished · worked').closest('li')!.textContent).toContain('Closed: One and 59 more');
    });

    it('says No checks yet where there are none', async () => {
      showWindow();
      const history = await openHistory();

      expect(await within(history).findByText('No checks yet.')).toBeInTheDocument();
    });

    it('offers the load failure’s way to try again where the read fails, and reads again', async () => {
      held.history = 'fails';
      showWindow();
      const history = await openHistory();

      const retry = await within(history).findByRole('button', { name: 'Try again' });
      held.history = [line({})];
      await userEvent.click(retry);

      expect(await within(history).findByText('Scheduled check · finished · worked')).toBeInTheDocument();
      expect(held.historyAskedFor).toEqual(['account-anna', 'account-anna']);
    });

    it('reads it again on opening it again, never drawing the read before', async () => {
      held.history = [line({})];
      showWindow();
      expect(await within(await openHistory()).findByText('Scheduled check · finished · worked')).toBeInTheDocument();
      await userEvent.click(screen.getByRole('button', { name: '‹ Connections' }));

      held.history = 'fails';
      const again = await openHistory();

      expect(await within(again).findByRole('button', { name: 'Try again' })).toBeInTheDocument();
      expect(within(again).queryByText('Scheduled check · finished · worked')).toBeNull();
      expect(held.historyAskedFor).toEqual(['account-anna', 'account-anna']);
    });
  });

  /** "Keep a connection's history 30 days, and fold a quiet past day into one line", issue 1145. */
  describe('a past day with no failure folds into one line that expands, and the history says where older days remain', () => {
    beforeEach(() => {
      vi.useFakeTimers({ toFake: ['Date'] });
      vi.setSystemTime(new Date(2026, 9, 16, 14, 0));
    });
    afterEach(() => {
      vi.useRealTimers();
    });

    const broughtIn = (id: string) => ({
      did: { ...didNothing, broughtIn: { count: 1, items: [{ id, title: `Item ${id}`, dismissed: false }] } },
    });
    /** A day's lines, newest first: 285 quiet checks around three that each brought an Item in. */
    const aQuietDay = (day: number, over: Record<string, unknown> = {}) => [
      line({ firstAt: at(day, 18, 0), lastAt: at(day, 23, 55), count: 200 }),
      line({ firstAt: at(day, 17, 55), lastAt: at(day, 17, 55), ...broughtIn(`${day}-c`) }),
      line({ firstAt: at(day, 12, 0), lastAt: at(day, 12, 0), ...broughtIn(`${day}-b`), ...over }),
      line({ firstAt: at(day, 9, 0), lastAt: at(day, 9, 0), ...broughtIn(`${day}-a`) }),
      line({ firstAt: at(day, 0, 0), lastAt: at(day, 8, 55), count: 85 }),
    ];
    const failed = { outcome: 'failed', message: 'unavailable', did: didNothing };
    const hhmm = (moment: string) => new Intl.DateTimeFormat('en-US', { hour: '2-digit', minute: '2-digit' }).format(new Date(moment));
    /** Yesterday's quiet day, its first quiet checks folded on from the evening before. */
    const begunTheEveningBefore = aQuietDay(15).map((one, index, all) =>
      index === all.length - 1 ? { ...one, firstAt: at(14, 20, 0) } : one,
    );

    it.each([
      { situation: 'yesterday, every check worked', lines: aQuietDay(15), day: 'Yesterday', folds: true },
      {
        situation: 'yesterday, its first quiet checks begun the evening before',
        lines: begunTheEveningBefore,
        day: 'Yesterday',
        folds: true,
      },
      { situation: 'yesterday, with one failure', lines: aQuietDay(15, failed), day: 'Yesterday', folds: false },
      { situation: 'today, every check worked', lines: aQuietDay(16), day: 'Today', folds: false },
      { situation: 'yesterday, a single line', lines: aQuietDay(15).slice(0, 1), day: 'Yesterday', folds: false },
      {
        situation: 'yesterday, the oldest day shown, where older lines remain than the history shows',
        lines: aQuietDay(15),
        day: 'Yesterday',
        folds: false,
        olderRemain: true,
      },
      {
        situation: 'yesterday, a pushed connection’s deliveries',
        lines: aQuietDay(15).slice(1, 4).map((one) => ({ ...one, reason: 'delivery' })),
        day: 'Yesterday',
        folds: false,
        account: PUSHED,
      },
    ])('$situation', async ({ lines, day, folds, account = ANNA, olderRemain = false }) => {
      held.sourceAccounts = [account];
      held.history = lines;
      held.olderRemain = olderRemain;
      showWindow();
      const history = await openHistory(account);

      const shown = within(await within(history).findByRole('region', { name: day })).getAllByRole('listitem');
      if (folds) {
        expect(shown).toHaveLength(1);
        // The span is the day's own, from its midnight however early its first quiet checks began.
        expect(shown[0]!.textContent).toBe(
          `${hhmm(at(15, 0, 0))}–${hhmm(at(15, 23, 55))}Checked 288 times · 3 brought something in · show them`,
        );
      } else {
        expect(shown).toHaveLength(lines.length);
        expect(within(history).queryByRole('button', { name: 'show them' })).toBeNull();
      }
    });

    it('shows the day’s own lines when show them is pressed, and folds them again with hide them', async () => {
      held.sourceAccounts = [ANNA];
      held.history = [...aQuietDay(16), ...aQuietDay(15)];
      showWindow();
      const history = await openHistory();
      const yesterday = await within(history).findByRole('region', { name: 'Yesterday' });

      await userEvent.click(within(yesterday).getByRole('button', { name: 'show them' }));

      expect(within(yesterday).getAllByRole('listitem')).toHaveLength(6);
      expect(within(yesterday).getByRole('button', { name: 'Item 15-b' })).toBeInTheDocument();
      expect(within(within(history).getByRole('region', { name: 'Today' })).getAllByRole('listitem')).toHaveLength(5);
      await userEvent.click(within(yesterday).getByRole('button', { name: 'hide them' }));
      expect(within(yesterday).getAllByRole('listitem')).toHaveLength(1);
    });

    it.each([
      {
        situation: 'older lines remain than the read carries',
        olderRemain: true,
        says: 'Older days follow, back to September 16',
      },
      { situation: 'the read carries every line', olderRemain: false, says: null },
    ])('ends saying how far back older days go only where $situation', async ({ olderRemain, says }) => {
      held.sourceAccounts = [ANNA];
      held.history = [line({})];
      held.olderRemain = olderRemain;
      showWindow();
      const history = await openHistory();
      await within(history).findByText('Scheduled check · finished · worked');

      expect(within(history).queryByText(/^Older days follow/)?.textContent ?? null).toBe(says);
    });
  });
});
/** "Show each connection as its own card, with its health and its fix, and add new ones from one button", issue 1349. */
describe('Connector management', () => {
  /** The moment the window is drawn at: only the clock is replaced, so the reads still settle on their own. */
  const NOW = new Date('2026-10-21T12:00:00.000Z');
  const minutesAgo = (minutes: number) => new Date(NOW.getTime() - minutes * 60_000).toISOString();

  const GMAIL_CARD = {
    id: 'gmail',
    displayName: 'Gmail',
    cardText: 'Conversations you label or star arrive as items.',
    asksFirst: true,
    choice: {
      question: 'Bring in conversations',
      options: [
        { value: 'label', label: 'Labelled Cockpit' },
        { value: 'star', label: 'Starred (flagged in Outlook)' },
      ],
    },
    names: { noun: 'label', example: 'a conversation labelled' },
  };
  const TEXT_MESSAGES_CARD = {
    id: 'twilio',
    displayName: 'Text messages',
    cardText: 'Text a note to Cockpit from your phone.',
    asksFirst: false,
    textedCode: { textTo: '+32460000000' },
  };
  /** A Gmail connection Cockpit pulls from, following the star. */
  const PULLED: SourceAccount = {
    id: 'account-gmail',
    connectorId: 'gmail',
    displayName: 'anna@example.com',
    connectedAt: '2026-10-01T09:00:00.000Z',
    lastTestedAt: minutesAgo(2),
    filesByName: false,
    dueInDays: null,
    granted: null,
    ownAlias: null,
    failingBecause: null,
    follows: 'star',
    followsLabel: 'Starred (flagged in Outlook)',
    keepsHistory: true,
    pulled: true,
  };
  /** A Teams connection its source pushes to. */
  const PUSHED: SourceAccount = { ...ADA, keepsHistory: true };
  const FAILING = 'Google no longer accepts the sign-in.';

  beforeEach(() => {
    vi.useFakeTimers({ toFake: ['Date'] });
    vi.setSystemTime(NOW);
    held.registry = [TEAMS_CARD, GMAIL_CARD, TEXT_MESSAGES_CARD];
    held.sourceNames = { teams: 'Microsoft Teams', gmail: 'Gmail', twilio: 'Text message' };
  });
  afterEach(() => {
    vi.useRealTimers();
  });

  function leavingTo(): ReturnType<typeof vi.fn> {
    const leaving = vi.fn();
    vi.spyOn(window, 'location', 'get').mockReturnValue({ assign: leaving } as unknown as Location);
    return leaving;
  }

  async function openAddConnection(): Promise<HTMLElement> {
    await userEvent.click(await screen.findByRole('button', { name: 'Add connection' }));
    return screen.findByRole('menu');
  }

  describe('the header says how many are connected and how many need attention, once the list has answered', () => {
    const failing = (id: string): SourceAccount => ({ ...PULLED, id, failingBecause: FAILING });
    const working = (id: string): SourceAccount => ({ ...PULLED, id });

    it.each([
      {
        situation: 'three connected, none failing',
        accounts: [working('a'), working('b'), working('c')],
        says: '3 connected',
      },
      {
        situation: 'five connected, two failing',
        accounts: [working('a'), working('b'), working('c'), failing('d'), failing('e')],
        says: '5 connected · 2 need attention',
      },
      {
        situation: 'five connected, one failing',
        accounts: [working('a'), working('b'), working('c'), working('d'), failing('e')],
        says: '5 connected · 1 needs attention',
      },
    ])('$situation', async ({ accounts, says }) => {
      held.sourceAccounts = accounts;

      showWindow();

      const header = await screen.findByText((_, element) => element?.tagName === 'P' && /^[0-9]+ connected/.test(element.textContent ?? ''));
      expect(header.textContent).toBe(says);
    });

    it('says no count where the list read failed, but its load failure and the way to try again', async () => {
      held.listFails = true;

      showWindow();

      expect(await screen.findByRole('button', { name: 'Try again' })).toBeInTheDocument();
      expect(screen.queryByText(/\d+ connected/)).toBeNull();
      expect(screen.queryByRole('button', { name: 'Add connection' })).toBeNull();
    });
  });

  describe('with anything connected, adding is the one Add connection button; with nothing, a card per source', () => {
    it('offers Add connection and no source cards once one is connected', async () => {
      held.sourceAccounts = [PUSHED];

      showWindow();

      expect(await screen.findByRole('button', { name: 'Add connection' })).toBeInTheDocument();
      expect(screen.queryByRole('button', { name: /^Connect / })).toBeNull();
      expect(screen.queryByText(GMAIL_CARD.cardText)).toBeNull();
    });

    it('lists, in its menu, each registered connector by name and sentence, and none the registry lacks', async () => {
      held.registry = [TEAMS_CARD, GMAIL_CARD];
      held.sourceAccounts = [PUSHED];
      showWindow();

      const menu = await openAddConnection();

      expect(within(menu).getAllByRole('menuitem').map((item) => item.getAttribute('aria-label'))).toEqual([
        'Connect Microsoft Teams',
        'Connect Gmail',
      ]);
      expect(within(menu).getByText(TEAMS_CARD.cardText)).toBeInTheDocument();
      expect(within(menu).getByText(GMAIL_CARD.cardText)).toBeInTheDocument();
      expect(within(menu).queryByText('Text messages')).toBeNull();
    });

    it('opens a Connect window with Teams’ sentence when Teams is picked, whose Connect leaves for Teams’ connect address', async () => {
      const leaving = leavingTo();
      held.sourceAccounts = [PUSHED];
      showWindow();
      const menu = await openAddConnection();

      await userEvent.click(within(menu).getByRole('menuitem', { name: 'Connect Microsoft Teams' }));

      const asked = await screen.findByRole('dialog', { name: 'Connect Microsoft Teams' });
      expect(leaving).not.toHaveBeenCalled();
      expect(within(asked).getByText(TEAMS_CARD.cardText)).toBeInTheDocument();
      await userEvent.click(within(asked).getByRole('button', { name: 'Connect' }));
      expect(leaving).toHaveBeenCalledWith('/v1/workspaces/ws-work/connections/teams/connect');
    });

    it('opens a Connect window saying Gmail’s sentence above its question when Gmail is picked', async () => {
      leavingTo();
      held.sourceAccounts = [PUSHED];
      showWindow();
      const menu = await openAddConnection();

      await userEvent.click(within(menu).getByRole('menuitem', { name: 'Connect Gmail' }));

      const asked = await screen.findByRole('dialog', { name: 'Connect Gmail' });
      const sentence = within(asked).getByText(GMAIL_CARD.cardText);
      const question = within(asked).getByText('Bring in conversations', { selector: 'p' });
      expect(sentence.compareDocumentPosition(question) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    });

    it('asks for the number rather than leaving when Text messages is picked', async () => {
      const leaving = leavingTo();
      held.sourceAccounts = [PUSHED];
      showWindow();
      const menu = await openAddConnection();

      await userEvent.click(within(menu).getByRole('menuitem', { name: 'Connect Text messages' }));

      expect(await screen.findByLabelText('Mobile number')).toBeInTheDocument();
      expect(leaving).not.toHaveBeenCalled();
      expect(screen.queryByRole('dialog', { name: 'Connect Text messages' })).toBeNull();
    });

    it('draws a card per connector, each with its own Connect, and no Add connection, with nothing connected', async () => {
      showWindow();

      expect(await screen.findByRole('button', { name: 'Connect Microsoft Teams' })).toBeInTheDocument();
      expect(screen.getByRole('button', { name: 'Connect Gmail' })).toBeInTheDocument();
      expect(screen.getByRole('button', { name: 'Connect Text messages' })).toBeInTheDocument();
      expect(screen.getByText(GMAIL_CARD.cardText)).toBeInTheDocument();
      expect(screen.queryByRole('button', { name: 'Add connection' })).toBeNull();
    });

    it('leaves at once from the Connect of a card whose connector asks nothing', async () => {
      const leaving = leavingTo();
      showWindow();

      await userEvent.click(await screen.findByRole('button', { name: 'Connect Microsoft Teams' }));

      expect(leaving).toHaveBeenCalledWith('/v1/workspaces/ws-work/connections/teams/connect');
      expect(screen.queryByRole('dialog', { name: /^Connect / })).toBeNull();
    });

    it('opens the Connect window, sentence first, from the Connect of a card whose connector asks something', async () => {
      const leaving = leavingTo();
      showWindow();

      await userEvent.click(await screen.findByRole('button', { name: 'Connect Gmail' }));

      const asked = await screen.findByRole('dialog', { name: 'Connect Gmail' });
      expect(within(asked).getByText(GMAIL_CARD.cardText)).toBeInTheDocument();
      expect(leaving).not.toHaveBeenCalled();
    });

    it('says to sign in with Google in place of Add connection to the guest, with something connected', async () => {
      held.sourceAccounts = [PUSHED];

      showWindow(undefined, true);

      expect(await screen.findByText('Sign in with Google to connect your own')).toBeInTheDocument();
      expect(screen.queryByRole('button', { name: 'Add connection' })).toBeNull();
    });
  });

  describe('each card names its source and says its health in words', () => {
    it.each([
      { situation: 'a pulled connection, working', account: PULLED, says: 'Healthy' },
      { situation: 'a pushed connection, working', account: PUSHED, says: 'Listening' },
      { situation: 'a pulled connection, failing', account: { ...PULLED, failingBecause: FAILING }, says: 'Needs attention' },
      { situation: 'a pushed connection, failing', account: { ...PUSHED, failingBecause: FAILING }, says: 'Needs attention' },
    ])('$situation', async ({ account, says }) => {
      held.sourceAccounts = [account];

      showWindow();

      expect(await screen.findByText(says)).toBeInTheDocument();
      expect(screen.getByText(account.displayName)).toBeInTheDocument();
      expect(screen.queryAllByText(/^(Healthy|Listening|Needs attention)$/)).toHaveLength(1);
    });

    it('still names the source of a connector that has no mark of its own', async () => {
      held.registry = [{ id: 'notion', displayName: 'Notion', cardText: 'Pages.', asksFirst: false }];
      held.sourceNames = { notion: 'Notion' };
      held.sourceAccounts = [{ ...PUSHED, connectorId: 'notion', displayName: 'Ada’s pages' }];

      showWindow();

      expect(await screen.findByText('Ada’s pages')).toBeInTheDocument();
      expect(screen.getByText('Notion')).toBeInTheDocument();
    });
  });

  describe('each card says what the connection follows, whether it files by name, and when it last worked', () => {
    it.each([
      { situation: 'Gmail following the star', account: PULLED, chips: ['Starred (flagged in Outlook)'], absent: [] },
      {
        situation: 'a choice with no label given',
        account: { ...PULLED, followsLabel: undefined, follows: 'folder-7' },
        chips: ['folder-7'],
        absent: [],
      },
      {
        situation: 'filing by name, the connector naming its noun',
        account: { ...PULLED, follows: 'label', followsLabel: 'Labelled Cockpit', filesByName: true },
        chips: ['Labelled Cockpit', 'Files by label'],
        absent: [],
      },
      {
        situation: 'filing by name, the connector naming no noun',
        account: { ...PULLED, connectorId: 'notion', filesByName: true },
        chips: ['Starred (flagged in Outlook)'],
        absent: [/^Files by/],
      },
    ])('$situation', async ({ account, chips, absent }) => {
      held.registry = [TEAMS_CARD, GMAIL_CARD, { id: 'notion', displayName: 'Notion', cardText: 'Pages.', asksFirst: false }];
      held.sourceAccounts = [account];

      showWindow();

      for (const chip of chips) expect(await screen.findByText(chip)).toBeInTheDocument();
      for (const none of absent) expect(screen.queryByText(none)).toBeNull();
    });

    it.each([
      {
        situation: 'following something, checked 2 minutes before now',
        account: PULLED,
        says: 'Checked 2 minutes ago',
        at: minutesAgo(2),
      },
      {
        situation: 'following nothing, worked an hour before now',
        account: { ...PUSHED, lastTestedAt: minutesAgo(60) },
        says: 'Worked 1 hour ago',
        at: minutesAgo(60),
      },
    ])('says, $situation, $says with the exact time on hover', async ({ account, says, at }) => {
      held.sourceAccounts = [account];

      showWindow();

      expect(await screen.findByText(says)).toHaveAttribute(
        'title',
        new Intl.DateTimeFormat('en-US', { dateStyle: 'medium', timeStyle: 'short' }).format(new Date(at)),
      );
    });

    it('says a pushed connection never tested sends to Cockpit as it happens', async () => {
      held.sourceAccounts = [PUSHED];

      showWindow();

      expect(await screen.findByText('Sends to Cockpit as it happens')).toBeInTheDocument();
      expect(screen.queryByText(/^(Checked|Worked) /)).toBeNull();
    });

    it('keeps saying the number to text on a connected phone', async () => {
      held.sourceAccounts = [
        { ...PUSHED, id: 'account-phone', connectorId: 'twilio', displayName: '+32470123456', keepsHistory: true },
      ];

      showWindow();

      expect(await screen.findByText('Text +32460000000 to add a note')).toBeInTheDocument();
      expect(screen.getByText('Text messages')).toBeInTheDocument();
    });
  });

  describe('a failing card says why inside the card, and offers Reconnect where signing in again ends it', () => {
    const FAILING_GMAIL: SourceAccount = { ...PULLED, failingBecause: FAILING };

    it('says the reason and Reconnect, which asks its question starting at the row’s answer', async () => {
      const leaving = leavingTo();
      held.sourceAccounts = [FAILING_GMAIL];
      showWindow();

      expect(await screen.findByText(FAILING)).toBeInTheDocument();
      await userEvent.click(screen.getByRole('button', { name: 'Reconnect' }));

      const asked = await screen.findByRole('dialog', { name: 'Connect Gmail' });
      expect(within(asked).getByRole('radio', { name: 'Starred (flagged in Outlook)' })).toBeChecked();
      expect(leaving).not.toHaveBeenCalled();
      await userEvent.click(within(asked).getByRole('button', { name: 'Connect' }));
      expect(leaving).toHaveBeenCalledWith(
        '/v1/workspaces/ws-work/connections/gmail/connect?choice=star&filesByName=false',
      );
    });

    it('says the reason and no Reconnect where its connector is not offered here', async () => {
      held.registry = [TEAMS_CARD];
      held.sourceAccounts = [FAILING_GMAIL];

      showWindow();

      expect(await screen.findByText(FAILING)).toBeInTheDocument();
      expect(screen.queryByRole('button', { name: 'Reconnect' })).toBeNull();
    });

    it('draws the reason of a connection that keeps no history as text rather than a control', async () => {
      held.sourceAccounts = [{ ...ADA, failingBecause: 'Microsoft no longer accepts the sign-in.' }];

      showWindow();

      expect(await screen.findByText('Microsoft no longer accepts the sign-in.')).toBeInTheDocument();
      expect(screen.queryByRole('button', { name: 'Microsoft no longer accepts the sign-in.' })).toBeNull();
    });

    it('says the reason to the guest, with no Reconnect', async () => {
      held.sourceAccounts = [FAILING_GMAIL];

      showWindow(undefined, true);

      expect(await screen.findByText(FAILING)).toBeInTheDocument();
      expect(screen.queryByRole('button', { name: 'Reconnect' })).toBeNull();
    });
  });

  describe('Check now and History are buttons on the cards that have them, and the menu keeps every entry', () => {
    it('asks for the check of the card’s own connection from its Check now, and says so on the list', async () => {
      held.sourceAccounts = [PULLED];
      showWindow();

      await userEvent.click(await screen.findByRole('button', { name: 'Check anna@example.com now' }));

      expect(checkedNow).toEqual(['account-gmail']);
      expect(await screen.findByRole('status')).toHaveTextContent('Checking anna@example.com now.');
    });

    it('draws no Check now on a pushed connection', async () => {
      held.sourceAccounts = [PUSHED];

      showWindow();

      expect(await screen.findByText('Ada Lovelace')).toBeInTheDocument();
      expect(screen.queryByRole('button', { name: /^Check .* now$/ })).toBeNull();
    });

    it.each([
      { situation: 'a connection that keeps a history', account: PULLED, drawn: true },
      { situation: 'a connection that keeps none', account: ADA, drawn: false },
    ])('draws History for $situation: $drawn', async ({ account, drawn }) => {
      held.sourceAccounts = [account];
      showWindow();

      expect(await screen.findByText(account.displayName)).toBeInTheDocument();
      expect(screen.queryByRole('button', { name: `History of ${account.displayName}` }) !== null).toBe(drawn);
    });

    it('opens the history of the card’s connection from its History', async () => {
      held.sourceAccounts = [PULLED];
      showWindow();

      await userEvent.click(await screen.findByRole('button', { name: 'History of anna@example.com' }));

      expect(await screen.findByRole('region', { name: 'History of anna@example.com' })).toBeInTheDocument();
      expect(held.historyAskedFor).toEqual(['account-gmail']);
    });

    it('lists, on the menu of a failing pulled Gmail, Reconnect, Check now, History…, Change… and Disconnect', async () => {
      held.sourceAccounts = [{ ...PULLED, failingBecause: FAILING }];
      showWindow();

      await userEvent.click(await screen.findByRole('button', { name: 'Actions for anna@example.com' }));

      expect((await screen.findAllByRole('menuitem')).map((item) => item.textContent)).toEqual([
        'Reconnect',
        'Check now',
        'History…',
        'Change…',
        'Disconnect',
      ]);
    });

    it('shows the guest History, and neither Check now nor a menu', async () => {
      held.sourceAccounts = [PULLED];

      showWindow(undefined, true);

      expect(await screen.findByRole('button', { name: 'History of anna@example.com' })).toBeInTheDocument();
      expect(screen.queryByRole('button', { name: 'Check anna@example.com now' })).toBeNull();
      expect(screen.queryByRole('button', { name: /^Actions for / })).toBeNull();
    });
  });

  /** "Getting started: connecting a second mailbox asks whether it belongs in a Workspace of its own", issue 2203. */
  describe('connecting a second mailbox asks whether it goes into a Workspace of its own', () => {
    const NOTES_CARD = {
      id: 'notes',
      displayName: 'Notes',
      cardText: 'Pages arrive as items.',
      asksFirst: true,
      choice: { question: 'Bring in', options: [{ value: 'starred', label: 'Starred pages' }] },
    };
    const QUESTION = /already has anna@example.com/;
    const GMAIL_CONNECT = '/v1/workspaces/ws-work/connections/gmail/connect?choice=label&filesByName=false';

    beforeEach(() => {
      held.registry = [TEAMS_CARD, GMAIL_CARD, NOTES_CARD];
    });

    async function openGmail(): Promise<HTMLElement> {
      const menu = await openAddConnection();
      await userEvent.click(within(menu).getByRole('menuitem', { name: 'Connect Gmail' }));
      return screen.findByRole('dialog', { name: 'Connect Gmail' });
    }

    it('asks nothing for the first mailbox', async () => {
      leavingTo();
      showWindow();

      await userEvent.click(await screen.findByRole('button', { name: 'Connect Gmail' }));
      const asked = await screen.findByRole('dialog', { name: 'Connect Gmail' });

      expect(within(asked).queryByText(QUESTION)).toBeNull();
    });

    it('asks for a second mailbox, with Into Work chosen', async () => {
      leavingTo();
      held.sourceAccounts = [PULLED];
      showWindow();

      const asked = await openGmail();

      expect(within(asked).getByText(QUESTION)).toBeInTheDocument();
      expect(within(asked).getByRole('radio', { name: 'Into Work' })).toBeChecked();
      expect(within(asked).getByRole('radio', { name: 'A new Workspace' })).not.toBeChecked();
      expect(within(asked).queryByLabelText('Name of the new Workspace')).toBeNull();
    });

    it('asks nothing when reconnecting the mailbox the Workspace holds', async () => {
      leavingTo();
      held.sourceAccounts = [{ ...PULLED, failingBecause: FAILING }];
      showWindow();

      await userEvent.click(await screen.findByRole('button', { name: 'Actions for anna@example.com' }));
      await userEvent.click(await screen.findByRole('menuitem', { name: 'Reconnect' }));
      const asked = await screen.findByRole('dialog', { name: 'Connect Gmail' });

      expect(within(asked).queryByText(QUESTION)).toBeNull();
    });

    it('asks nothing of a connector that is not a mailbox', async () => {
      leavingTo();
      held.sourceAccounts = [PULLED];
      showWindow();

      const menu = await openAddConnection();
      await userEvent.click(within(menu).getByRole('menuitem', { name: 'Connect Notes' }));
      const asked = await screen.findByRole('dialog', { name: 'Connect Notes' });

      expect(within(asked).queryByText(QUESTION)).toBeNull();
    });

    it('refuses an empty name, sending nothing and not leaving', async () => {
      const leaving = leavingTo();
      held.sourceAccounts = [PULLED];
      showWindow();

      const asked = await openGmail();
      await userEvent.click(within(asked).getByRole('radio', { name: 'A new Workspace' }));
      await userEvent.click(within(asked).getByRole('button', { name: 'Connect' }));

      expect(await within(asked).findByText('Give the new Workspace a name.')).toBeInTheDocument();
      expect(held.commands).toHaveLength(0);
      expect(leaving).not.toHaveBeenCalled();
    });

    it('makes the Workspace first, then leaves for its connect trip carrying the other answers', async () => {
      const leaving = leavingTo();
      held.sourceAccounts = [PULLED];
      showWindow();

      const asked = await openGmail();
      await userEvent.click(within(asked).getByRole('radio', { name: 'A new Workspace' }));
      await userEvent.type(within(asked).getByLabelText('Name of the new Workspace'), 'Northwind');
      await userEvent.click(within(asked).getByRole('checkbox', { name: /File it on the panel/ }));
      await userEvent.click(within(asked).getByRole('button', { name: 'Connect' }));

      await waitFor(() => expect(leaving).toHaveBeenCalledTimes(1));
      expect(held.commands).toHaveLength(1);
      expect(held.commands[0]).toMatchObject({ name: 'create_workspace', payload: { name: 'Northwind' } });
      const newId = held.commands[0]!.payload.workspaceId;
      expect(newId).not.toBe('ws-work');
      expect(leaving).toHaveBeenCalledWith(`/v1/workspaces/${newId}/connections/gmail/connect?choice=label&filesByName=true`);
    });

    it('stops before leaving when the Workspace is refused, the window open and the name still typed', async () => {
      const leaving = leavingTo();
      held.commandFails = true;
      held.sourceAccounts = [PULLED];
      showWindow();

      const asked = await openGmail();
      await userEvent.click(within(asked).getByRole('radio', { name: 'A new Workspace' }));
      await userEvent.type(within(asked).getByLabelText('Name of the new Workspace'), 'Northwind');
      await userEvent.click(within(asked).getByRole('button', { name: 'Connect' }));

      await waitFor(() => expect(held.commands).toHaveLength(1));
      expect(leaving).not.toHaveBeenCalled();
      expect(screen.getByRole('dialog', { name: 'Connect Gmail' })).toBeInTheDocument();
      expect(within(asked).getByLabelText('Name of the new Workspace')).toHaveValue('Northwind');
    });

    it('makes one Workspace when Connect is pressed twice', async () => {
      const leaving = leavingTo();
      held.sourceAccounts = [PULLED];
      showWindow();

      const asked = await openGmail();
      await userEvent.click(within(asked).getByRole('radio', { name: 'A new Workspace' }));
      await userEvent.type(within(asked).getByLabelText('Name of the new Workspace'), 'Northwind');
      const connect = within(asked).getByRole('button', { name: 'Connect' });
      await userEvent.click(connect);
      await userEvent.click(connect);

      await waitFor(() => expect(leaving).toHaveBeenCalled());
      expect(held.commands).toHaveLength(1);
      expect(leaving).toHaveBeenCalledTimes(1);
    });

    it('into this Workspace sends no command and leaves as before', async () => {
      const leaving = leavingTo();
      held.sourceAccounts = [PULLED];
      showWindow();

      const asked = await openGmail();
      await userEvent.click(within(asked).getByRole('button', { name: 'Connect' }));

      expect(held.commands).toHaveLength(0);
      expect(leaving).toHaveBeenCalledWith(GMAIL_CONNECT);
    });
  });

  /** "Connecting mail: Connect asks the mark in words a newcomer can't follow", issue 2211. */
  describe('a mail connector whose manifest says its two modes is asked as two pictured cards', () => {
    const MODES_OF = (mark: Record<string, string>, name: Record<string, string>) => ({
      mark: { drawn: 'star', ...mark },
      name: { drawn: 'chip', ...name },
    });
    const GMAIL_MODES = MODES_OF(
      { value: 'star', word: 'star', marked: 'starred', title: 'Mail you star', fits: 'If you use labels to sort your mail' },
      { value: 'label', word: 'label', title: "Mail you label with a panel's name", fits: 'If you use labels as to-do lists' },
    );
    const OUTLOOK_MODES = MODES_OF(
      { value: 'flag', word: 'flag', marked: 'flagged', drawn: 'flag', title: 'Mail you flag', fits: 'If you use categories to sort your mail' },
      { value: 'category', word: 'category', drawn: 'tag', title: "Mail you categorise with a panel's name", fits: 'If you use categories as to-do lists' },
    );
    const HELP = "Label it in Gmail itself; Outlook can't label Gmail mail.";
    const GMAIL = {
      id: 'gmail',
      displayName: 'Gmail',
      cardText: 'Sign in with Google.',
      asksFirst: true,
      choice: {
        question: 'Bring in conversations',
        options: [
          { value: 'label', label: 'Labelled Cockpit' },
          { value: 'star', label: 'Starred (flagged in Outlook)' },
        ],
        modes: GMAIL_MODES,
      },
      names: { noun: 'label', example: 'a conversation labelled', help: HELP },
      pulled: true,
    };
    const OUTLOOK = {
      id: 'outlook',
      displayName: 'Outlook',
      cardText: 'Sign in with Microsoft.',
      asksFirst: true,
      choice: {
        question: 'Bring in messages',
        options: [
          { value: 'flag', label: 'Flagged for follow-up' },
          { value: 'category', label: 'Category Cockpit' },
        ],
        modes: OUTLOOK_MODES,
      },
      names: { noun: 'category', example: 'a message with the category' },
      asksOwnAlias: true,
      pulled: true,
    };
    const ROW = (connectorId: string, follows: string): SourceAccount => ({
      ...ADA,
      id: `account-${connectorId}`,
      connectorId,
      displayName: 'Ada’s mail',
      lastTestedAt: '2026-10-16T09:00:00.000Z',
      follows,
      followsLabel: 'the old label',
      filesByName: true,
      pulled: true,
    });

    beforeEach(() => {
      held.registry = [TEAMS_CARD, GMAIL, OUTLOOK];
      held.sourceNames = { ...held.sourceNames, outlook: 'Outlook', gmail: 'Gmail' };
    });

    async function connecting(name: string): Promise<HTMLElement> {
      await userEvent.click(await screen.findByRole('button', { name: `Connect ${name}` }));
      return screen.findByRole('dialog', { name: `Connect ${name}` });
    }

    it.each([
      {
        mail: 'Gmail',
        picked: /^Mail you star/,
        other: /^Mail you label with a panel's name/,
        fits: ['If you use labels to sort your mail', 'If you use labels as to-do lists'],
        reasons: ['no label', 'not starred'],
      },
      {
        mail: 'Outlook',
        picked: /^Mail you flag/,
        other: /^Mail you categorise with a panel's name/,
        fits: ['If you use categories to sort your mail', 'If you use categories as to-do lists'],
        reasons: ['no category', 'not flagged'],
      },
    ])('Connect $mail draws the mark first and picked, then the name, with each card’s rows and reasons', async ({ mail, picked, other, fits, reasons }) => {
      showWindow();

      const asked = await connecting(mail);

      expect(within(asked).getByRole('radio', { name: picked })).toBeChecked();
      expect(within(asked).getByRole('radio', { name: other })).not.toBeChecked();
      for (const line of fits) expect(within(asked).getByText(line)).toBeInTheDocument();
      expect(within(asked).getAllByText(`In ${mail}`)).toHaveLength(2);
      expect(within(asked).getAllByText('In Cockpit')).toHaveLength(2);
      for (const reason of ['you have a Bills panel', 'you have no Holiday panel', ...reasons]) {
        expect(within(asked).getAllByText(reason).length).toBeGreaterThan(0);
      }
      expect(within(asked).getByText('Flights to Rome')).toBeInTheDocument();
      expect(within(asked).getByText('You can change this, and add a due date, later.')).toBeInTheDocument();
    });

    it('Connect asks nothing but the mode: no tick box, no due date, no alias, no connector sentence', async () => {
      showWindow();

      for (const mail of ['Gmail', 'Outlook']) {
        const asked = await connecting(mail);
        expect(within(asked).queryByRole('checkbox')).toBeNull();
        expect(within(asked).queryByRole('textbox')).toBeNull();
        expect(within(asked).queryByText(/Sign in with/)).toBeNull();
        await userEvent.click(within(asked).getByRole('button', { name: 'Cancel' }));
        await waitFor(() => expect(screen.queryByRole('dialog', { name: `Connect ${mail}` })).toBeNull());
      }
    });

    it.each([
      { picks: null, leaves: 'star' },
      { picks: "Mail you label with a panel's name", leaves: 'label' },
    ])('Connect leaves with the $leaves where $picks is picked, filing by name either way', async ({ picks, leaves }) => {
      const leaving = leavingTo();
      showWindow();

      const asked = await connecting('Gmail');
      if (picks) await userEvent.click(within(asked).getByText(picks));
      await userEvent.click(within(asked).getByRole('button', { name: 'Connect' }));

      expect(leaving).toHaveBeenCalledWith(`/v1/workspaces/ws-work/connections/gmail/connect?choice=${leaves}&filesByName=true`);
    });

    it('a connector that says no modes is still asked as buttons', async () => {
      const { modes: _unsaid, ...buttons } = GMAIL.choice;
      held.registry = [{ ...GMAIL, choice: buttons }];
      showWindow();

      const asked = await connecting('Gmail');

      expect(within(asked).getByRole('radio', { name: 'Labelled Cockpit' })).toBeChecked();
      expect(within(asked).getByRole('checkbox', { name: 'File it on the panel named after its label' })).toBeInTheDocument();
    });

    it('Change… shows the cards at the held mode, then the due date and, for Outlook, the alias, and no tick box', async () => {
      held.sourceAccounts = [ROW('outlook', 'category')];
      showWindow();

      await userEvent.click(await screen.findByRole('button', { name: 'Actions for Ada’s mail' }));
      await userEvent.click(await screen.findByRole('menuitem', { name: 'Change…' }));
      const changing = await screen.findByRole('dialog', { name: 'Change Ada’s mail' });

      expect(within(changing).getByRole('radio', { name: /^Mail you categorise with a panel's name/ })).toBeChecked();
      expect(within(changing).getByRole('radio', { name: /^Mail you flag/ })).not.toBeChecked();
      expect(within(changing).getByRole('checkbox', { name: 'Give it a due date' })).toBeInTheDocument();
      expect(within(changing).getByRole('textbox', { name: 'Your Cockpit alias' })).toBeInTheDocument();
      expect(within(changing).queryByRole('checkbox', { name: /File it on the panel/ })).toBeNull();
      expect(within(changing).getAllByText('In Outlook')).toHaveLength(2);
    });

    it('Change… on Gmail at the star picks the star card, with the due date below', async () => {
      held.sourceAccounts = [ROW('gmail', 'star')];
      showWindow();

      await userEvent.click(await screen.findByRole('button', { name: 'Actions for Ada’s mail' }));
      await userEvent.click(await screen.findByRole('menuitem', { name: 'Change…' }));
      const changing = await screen.findByRole('dialog', { name: 'Change Ada’s mail' });

      expect(within(changing).getByRole('radio', { name: /^Mail you star/ })).toBeChecked();
      expect(within(changing).getByRole('checkbox', { name: 'Give it a due date' })).toBeInTheDocument();
      expect(within(changing).queryByRole('textbox', { name: 'Your Cockpit alias' })).toBeNull();
    });

    it('Save with the other card picked sends the one choice and nothing about filing by name', async () => {
      held.sourceAccounts = [{ ...ROW('gmail', 'star'), filesByName: false }];
      showWindow();

      await userEvent.click(await screen.findByRole('button', { name: 'Actions for Ada’s mail' }));
      await userEvent.click(await screen.findByRole('menuitem', { name: 'Change…' }));
      const changing = await screen.findByRole('dialog', { name: 'Change Ada’s mail' });
      await userEvent.click(within(changing).getByText("Mail you label with a panel's name"));
      await userEvent.click(within(changing).getByRole('button', { name: 'Save' }));

      expect(sent).toHaveBeenCalledTimes(1);
      expect(sent.mock.calls[0]![0]).toMatchObject({ name: 'set_connection_choice', payload: { choice: 'label' } });
    });

    it.each([
      { connector: 'gmail', follows: 'star', says: 'Mail you star' },
      { connector: 'gmail', follows: 'label', says: "Mail you label with a panel's name" },
      { connector: 'outlook', follows: 'flag', says: 'Mail you flag' },
      { connector: 'outlook', follows: 'category', says: "Mail you categorise with a panel's name" },
    ])('the connection card names $connector on $follows as "$says", with no separate files-by chip', async ({ connector, follows, says }) => {
      held.sourceAccounts = [ROW(connector, follows)];
      showWindow();

      expect(await screen.findByText(says)).toBeInTheDocument();
      expect(screen.queryByText('the old label')).toBeNull();
      expect(screen.queryByText(/^Files by /)).toBeNull();
    });

    it('says to label in Gmail itself under a Gmail connection, and says nothing of it under an Outlook one', async () => {
      held.sourceAccounts = [ROW('gmail', 'label'), { ...ROW('outlook', 'flag'), id: 'account-outlook-2', displayName: 'Ada’s other mail' }];
      showWindow();

      expect(await screen.findAllByText(HELP)).toHaveLength(1);
    });

    it('says nothing of labelling under a Gmail connection that follows the star', async () => {
      held.sourceAccounts = [ROW('gmail', 'star')];
      showWindow();

      expect(await screen.findByText('Mail you star')).toBeInTheDocument();
      expect(screen.queryByText(HELP)).toBeNull();
    });
  });

  /** The Outlook choice names the follow-up flag as the mark, with a line saying importance does not count (issue 1758). */
  describe('the Outlook choice says the follow-up flag is the mark, with the line under it', () => {
    const NOTE = "Importance and other categories don't bring mail in.";
    const OUTLOOK_CARD = {
      id: 'outlook',
      displayName: 'Outlook',
      cardText: 'Messages you flag, or categorise Cockpit, arrive as items.',
      asksFirst: true,
      choice: {
        question: 'Bring in messages',
        options: [
          { value: 'flag', label: 'Flagged for follow-up' },
          { value: 'category', label: 'Category Cockpit' },
        ],
        note: NOTE,
      },
      names: { noun: 'category', example: 'a message with the category' },
      pulled: true,
    };
    const GMAIL_CARD = {
      id: 'gmail',
      displayName: 'Gmail',
      cardText: 'Conversations you label Cockpit arrive as items.',
      asksFirst: true,
      choice: {
        question: 'Bring in conversations',
        options: [
          { value: 'label', label: 'Labelled Cockpit' },
          { value: 'star', label: 'Starred (flagged in Outlook)' },
        ],
      },
      pulled: true,
    };
    const OUTLOOK_ROW: SourceAccount = {
      ...ADA,
      id: 'account-outlook',
      connectorId: 'outlook',
      displayName: 'Ada’s mail',
      lastTestedAt: '2026-10-16T09:00:00.000Z',
      follows: 'flag',
      followsLabel: 'Flagged for follow-up',
      followsListed: 'flagged',
    };

    beforeEach(() => {
      held.registry = [TEAMS_CARD, OUTLOOK_CARD, GMAIL_CARD];
      held.sourceNames = { ...held.sourceNames, outlook: 'Outlook', gmail: 'Gmail' };
    });

    it('Connect for Outlook offers the follow-up flag to start, and the category, with the line under them', async () => {
      showWindow();

      await userEvent.click(await screen.findByRole('button', { name: 'Connect Outlook' }));
      const asked = await screen.findByRole('dialog', { name: 'Connect Outlook' });

      expect(within(asked).getByRole('radio', { name: 'Flagged for follow-up' })).toBeChecked();
      expect(within(asked).getByRole('radio', { name: 'Category Cockpit' })).not.toBeChecked();
      expect(within(asked).getByText(NOTE)).toBeInTheDocument();
      expect(within(asked).getByRole('radiogroup', { name: 'Bring in messages' })).toHaveAccessibleDescription(NOTE);
    });

    it('Change… on an Outlook row offers the same options and line, starting at the one held', async () => {
      held.sourceAccounts = [OUTLOOK_ROW];
      showWindow();

      await userEvent.click(await screen.findByRole('button', { name: 'Actions for Ada’s mail' }));
      await userEvent.click(await screen.findByRole('menuitem', { name: 'Change…' }));
      const changing = await screen.findByRole('dialog', { name: 'Change Ada’s mail' });

      expect(within(changing).getByRole('radio', { name: 'Flagged for follow-up' })).toBeChecked();
      expect(within(changing).getByRole('radio', { name: 'Category Cockpit' })).not.toBeChecked();
      expect(within(changing).getByText(NOTE)).toBeInTheDocument();
    });

    it('the card chip shows the follow-up label the server gives it', async () => {
      held.sourceAccounts = [OUTLOOK_ROW];
      showWindow();

      expect(await screen.findByText('Flagged for follow-up')).toBeInTheDocument();
    });

    it('Connect for Gmail draws no line under its options', async () => {
      showWindow();

      await userEvent.click(await screen.findByRole('button', { name: 'Connect Gmail' }));
      const asked = await screen.findByRole('dialog', { name: 'Connect Gmail' });

      expect(within(asked).getByRole('radio', { name: 'Labelled Cockpit' })).toBeChecked();
      expect(asked.textContent).not.toContain('Importance and other categories');
    });
  });
});

/** "Read pasted Teams links: connecting Teams asks for no read permission", issue 1754. */
describe('Connector management', () => {
  describe('a connection says what it may read, in its connector’s words', () => {
    const TEAMS_ASKING = {
      ...TEAMS_CARD,
      permissions: [
        { code: 'chats', granted: 'Reads pasted chat links' },
        { code: 'channels', withheld: "Channel posts need your IT's approval" },
      ],
    };
    const CHATS = 'Reads pasted chat links';
    const CHANNELS_WITHHELD = "Channel posts need your IT's approval";

    it.each([
      { situation: 'chats and channel posts', granted: ['chats', 'channels'], says: [CHATS] },
      { situation: 'chats only', granted: ['chats'], says: [CHATS, CHANNELS_WITHHELD] },
      { situation: 'nothing', granted: [], says: [] },
      { situation: 'a connection made before the grant was kept', granted: null, says: [] },
    ])('says $says for a connection granting $situation', async ({ granted, says }) => {
      held.registry = [TEAMS_ASKING];
      held.sourceAccounts = [{ ...ADA, granted }];

      showWindow();

      expect(await screen.findByText('Ada Lovelace')).toBeInTheDocument();
      for (const sentence of [CHATS, CHANNELS_WITHHELD]) {
        await waitFor(() => expect(screen.queryByText(sentence) !== null).toBe((says as string[]).includes(sentence)));
      }
    });

    it('says nothing of what it may read for a connector that describes no permissions', async () => {
      held.sourceAccounts = [{ ...ADA, granted: ['chats'] }];

      showWindow();

      expect(await screen.findByText('Ada Lovelace')).toBeInTheDocument();
      expect(screen.queryByText(CHATS)).toBeNull();
      expect(screen.queryByText(CHANNELS_WITHHELD)).toBeNull();
    });
  });
});
