import { useEffect, useRef, useState } from 'react';
import * as DropdownMenu from '@radix-ui/react-dropdown-menu';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import {
  registeredConnectorListSchema,
  uuidv7,
  type RegisteredConnectorList,
  type SourceAccount,
} from '@cockpit/shared';
import { api, refusal } from '../api/client';
import { snapshotQuery, useCheckConnectionNow, useSendCommand, whyNotDone } from '../api/queries';
import { useChangeConnection, useSourceAccounts } from '../api/sourceAccounts';
import { checkWaitingNote, type CheckAsked } from '../connectionHistory';
import type { ConnectOutcome, RefusedBecause } from '../connections';
import { dateTimeLabel } from '../dateFormat';
import { whenCaptured } from '../duplicates';
import { sourceNamed, type SourceNames } from '../itemSource';
import { useUndo } from '../undo';
import { ChangeConnectionChoice, ConnectWithChoice, type ConnectAnswer, type ConnectorChoice, type ConnectorNames } from './ConnectionChoice';
import { ConnectionHistory, useCheckEnding } from './ConnectionHistory';
import { ConnectPhone, type PhoneConnector } from './ConnectPhone';
import { DeleteQuestion } from './DeleteQuestion';
import { EmailToCockpit } from './EmailToCockpit';
import { LoadFailure } from './LoadFailure';
import { CloseWindow, ManageWindow } from './ManageWindow';
import { RowMenu } from './Menu';
import { SettingsPanel } from './SettingsPanel';
import { SourceMark } from './SourceMark';

/** The connectors the registry holds, which the Add-a-connection cards are drawn from (issue 894). */
async function fetchRegisteredConnectors(): Promise<RegisteredConnectorList> {
  const res = await api.v1.connectors.$get();
  if (!res.ok) throw refusal('connectors', res.status);
  return registeredConnectorListSchema.parse(await res.json());
}

/**
 * What a trip that did not connect says where its connector gave no sentence
 * of its own: trying again is the whole advice.
 */
const REFUSED = 'That did not connect. Nothing was stored. Try again.';

/**
 * Connecting a registered source is a navigation, not a request: the browser
 * leaves for Microsoft and comes back to a page, so there is nothing here to
 * await and nothing to parse - the same shape `SIGN_IN_PATH` (`api/client.ts`)
 * has, and the same reason.
 *
 * It comes back to `/w/<workspaceId>?connections=connected|refused`, which is
 * what reopens this window over the Workspace it was started from.
 */
function connectPath(workspaceId: string, connectorId: string, answer: ConnectAnswer = {}): string {
  const path = `/v1/workspaces/${encodeURIComponent(workspaceId)}/connections/${encodeURIComponent(connectorId)}/connect`;
  // The answers to the connector's one question and to whether it files by
  // name, which the Worker carries through the source in the attempt it keeps
  // (issues 942, 1147).
  const asked = new URLSearchParams();
  if (answer.choice !== undefined) asked.set('choice', answer.choice);
  if (answer.filesByName !== undefined) asked.set('filesByName', String(answer.filesByName));
  // And how many days after it arrives each Item is due, `none` for none (issue 1409).
  if (answer.dueInDays !== undefined) asked.set('dueInDays', answer.dueInDays === null ? 'none' : String(answer.dueInDays));
  // And your Cockpit alias, `none` for none (issue 1760).
  if (answer.ownAlias !== undefined) asked.set('ownAlias', answer.ownAlias ?? 'none');
  const query = asked.toString();
  return query ? `${path}?${query}` : path;
}

/** One connector Add a connection offers. */
interface Card {
  id: string;
  name: string;
  text: string;
  /** What its connector asks before Connect leaves, where it asks anything (issue 942). */
  choice?: ConnectorChoice | undefined;
  /** How its connector speaks of names, where it reports any: Connect asks whether to file by them too (issue 1147). */
  names?: ConnectorNames | undefined;
  /** Whether its connector is pulled: Connect asks whether to give each Item a due date too (issue 1409). */
  pulled?: boolean | undefined;
  /** Whether its connector asks for your Cockpit alias: Connect asks for it too (issue 1760). */
  asksOwnAlias?: boolean | undefined;
  /** Present where its connector connects a phone by a texted code rather than by leaving: Connect asks for a number (issue 1335). */
  textedCode?: { textTo: string } | undefined;
}

/** What the guest is told in place of every way to connect. */
const GUEST_SENTENCE = 'Sign in with Google to connect your own';

/**
 * What a connection card calls its source: the connector's own name where its
 * listing has loaded and the names map knows the source - the map calls an Item
 * of it what the Item is ("Text message"), not what the entry is.
 */
function sourceLine(account: SourceAccount, names: SourceNames, connectorName?: string): string {
  const named = sourceNamed(names, account.connectorId);
  return connectorName && named !== account.connectorId ? connectorName : named;
}

/**
 * The badge on a connection card ("Show each connection as its own card",
 * issue 1349): **Healthy** for one Cockpit checks, **Listening** for one that
 * sends to Cockpit, both with a pulsing dot, or **Needs attention**.
 */
function StatusPill({ account }: { account: SourceAccount }) {
  if (account.failingBecause)
    return (
      <span className="inline-flex shrink-0 items-center gap-1.5 rounded-full bg-over/10 px-2 py-0.5 text-xs font-medium text-over-ink">
        <span className="size-1.5 rounded-full bg-over" />
        Needs attention
      </span>
    );
  return (
    <span className="inline-flex shrink-0 items-center gap-1.5 rounded-full bg-cat-green-tint px-2 py-0.5 text-xs font-medium text-ink">
      <span className="size-1.5 rounded-full bg-cat-green motion-safe:animate-pulse" />
      {account.pulled ? 'Healthy' : 'Listening'}
    </span>
  );
}

function Chip({ children }: { children: React.ReactNode }) {
  return (
    // Wraps anywhere, so a long address on a phone never pushes the card wider than the screen (issue 1760).
    <span className="max-w-full shrink-0 rounded-md border border-shade/10 bg-shade/5 px-1.5 py-0.5 text-xs text-ink-soft [overflow-wrap:anywhere]">
      {children}
    </span>
  );
}

/** A card's button for the two things done to it most, always drawn rather than revealed under the pointer. */
function IconButton({ label, onClick, children }: { label: string; onClick: () => void; children: React.ReactNode }) {
  return (
    <button
      type="button"
      aria-label={label}
      title={label}
      onClick={onClick}
      className="grid size-8 place-items-center rounded-md text-ink-faint hover:bg-accent-tint hover:text-accent-deep"
    >
      <svg
        viewBox="0 0 24 24"
        aria-hidden="true"
        className="size-4"
        fill="none"
        stroke="currentColor"
        strokeWidth={2}
        strokeLinejoin="round"
        strokeLinecap="round"
      >
        {children}
      </svg>
    </button>
  );
}

/** The header's one button that offers every source, each with its mark and its sentence clamped to two lines. */
function AddConnection({
  cards,
  onPick,
}: {
  cards: Card[];
  onPick: (card: Card, openedFrom: HTMLElement | null) => void;
}) {
  const trigger = useRef<HTMLButtonElement>(null);
  const chose = useRef(false);
  return (
    <DropdownMenu.Root>
      <DropdownMenu.Trigger
        ref={trigger}
        className="inline-flex items-center gap-1.5 rounded-md bg-accent px-3 py-1.5 text-sm font-medium text-on-accent shadow-sm hover:bg-accent-hover disabled:opacity-50"
      >
        <span aria-hidden className="text-base leading-none">
          +
        </span>{' '}
        Add connection
      </DropdownMenu.Trigger>
      <DropdownMenu.Portal>
        <DropdownMenu.Content
          align="end"
          sideOffset={6}
          // Every entry opens a window that takes the focus, so the restore to this
          // button is skipped after a pick and kept on a plain dismiss (`RowMenu`'s rule).
          onCloseAutoFocus={(event) => {
            if (!chose.current) return;
            chose.current = false;
            event.preventDefault();
          }}
          className="z-floating w-[24rem] max-w-[calc(100vw-2rem)] rounded-xl border border-shade/10 bg-surface p-1.5 shadow-lg"
        >
          {cards.map((card) => (
            <DropdownMenu.Item
              key={card.id}
              // Named for what it does, as the gallery's Connect is.
              aria-label={`Connect ${card.name}`}
              onSelect={() => {
                chose.current = true;
                onPick(card, trigger.current);
              }}
              className="flex cursor-pointer items-start gap-3 rounded-lg p-2.5 outline-none data-[highlighted]:bg-accent-tint"
            >
              <SourceMark connectorId={card.id} />
              <span className="min-w-0">
                <span className="block text-sm font-semibold text-ink-strong">{card.name}</span>
                <span className="line-clamp-2 text-xs text-ink-faint">{card.text}</span>
              </span>
            </DropdownMenu.Item>
          ))}
        </DropdownMenu.Content>
      </DropdownMenu.Portal>
    </DropdownMenu.Root>
  );
}

/**
 * Where a Workspace's source accounts are managed ("Connect a Microsoft Teams
 * source account", issue 485; "Connect a workspace to Claude Code", issue
 * 569): what is connected, and what can be added.
 *
 * **A card per connection, and one way to add** ("Show each connection as its
 * own card", issue 1349). Each card says its health and carries its fix; what
 * can be added is the header's Add connection menu once anything is connected,
 * and a gallery of every source before.
 *
 * **Workspace-scoped.** A connection belongs
 * to the Workspace that made it and no other Workspace ever sees it, which is
 * why it is opened from the Workspace's own tab rather than from the header's
 * menu, and why every read and every change here names a Workspace.
 *
 * **The list is never served from a copy** (`sourceAccountsQuery`), and a
 * connection that is not there is never drawn: connecting Teams comes back from
 * Microsoft as a fresh read, and connecting a phone waits for the server's own
 * answer - a drawn row would say a credential exists. **What is taken away or
 * changed is drawn at the click** ("Show a connection change the moment you make
 * it", issue 1369): a disconnect, a new choice, files by name, and *Check now*'s
 * note, over the list as read until a read that began after the answer lands
 * (`useSourceAccounts`). The questions close at the click, so a refusal puts the
 * row back and says why in the undo bar; the note, in a window that stays open,
 * says it where it stands.
 */
export default function ManageConnections({
  workspaceId,
  workspaceName,
  /** How the last connect attempt went, where the browser has just come back from one. */
  outcome,
  because,
  open,
  onClose,
  returnFocusTo,
  picker,
  guest = false,
  historyOfId,
  onHistoryShown,
}: {
  /**
   * The shared guest, who connects nothing: the server refuses it anyway
   * (`auth/guest-connections.ts`), so this offers the way to connect one's own
   * in place of every Connect, Disconnect, Test and Edit (issue 772).
   */
  guest?: boolean | undefined;
  /** The connection whose history is drawn at once, where the Inbox's ↻ named one as failed ("Inbox: mail you just labelled waits for the five-minute check, or a Check now per connection in Settings: add a ↻ to the Inbox heading that checks them all now", issue 1835). */
  historyOfId?: string | undefined;
  /** Told once the history asked for is drawn, so the request is not made again by a window that is opened over again. */
  onHistoryShown?: (() => void) | undefined;
  /** What picks the workspace, drawn under the intro. */
  picker?: React.ReactNode;
  workspaceId: string;
  workspaceName: string;
  outcome?: ConnectOutcome | undefined;
  /** Which connector refused the grant, and the code it gave, where its own account step did. */
  because?: RefusedBecause | undefined;
  open: boolean;
  onClose: () => void;
  returnFocusTo?: HTMLElement | null | undefined;
}) {
  // What each source is called, from the Workspace's own snapshot, which is
  // read anyway - and kept, so the rows are named offline too. Never stale
  // here, so opening this window never re-reads the whole snapshot (which
  // also counts as a guest opening Dashboards); the Workspace's own readers
  // keep it current.
  const { data: names } = useQuery({
    ...snapshotQuery(workspaceId),
    enabled: open,
    staleTime: Infinity,
    select: (snapshot) => snapshot.sourceNames,
  });
  // The account's Email to Cockpit address, from the same held copy: every
  // Workspace's carries it, and none where the environment receives no mail.
  const { data: mail } = useQuery({
    ...snapshotQuery(workspaceId),
    enabled: open,
    staleTime: Infinity,
    select: (snapshot) => snapshot.emailToCockpit ?? null,
  });
  const registry = useQuery({
    queryKey: ['registeredConnectors'],
    queryFn: fetchRegisteredConnectors,
    enabled: open,
  });
  const { data, error, refetch, isFetching } = useSourceAccounts(workspaceId, open, registry.data?.connectors);
  const [disconnecting, setDisconnecting] = useState<string | null>(null);
  /**
   * The card whose connector's question is being asked before Connect leaves
   * (issue 942) - and the option to start at, where a row is being reconnected.
   */
  const [asking, setAsking] = useState<
    | (Card & {
        startAt?: string | undefined;
        startFilesByName?: boolean | undefined;
        startDueInDays?: number | null | undefined;
        startOwnAlias?: string | null | undefined;
        /** Signing in again on a row the Workspace holds, which never asks where it goes (issue 2203). */
        reconnecting?: boolean | undefined;
      })
    | null
  >(null);
  const sendCommand = useSendCommand();
  /** Whether a new Workspace is being made for a Connect, so a second press makes no second one (issue 2203). */
  const makingWorkspace = useRef(false);
  const askingOpenedFrom = useRef<HTMLElement | null>(null);
  /** The row whose choice is being changed with *Change…* (issue 942). */
  const [changingChoice, setChangingChoice] = useState<SourceAccount | null>(null);
  /** The row whose history is drawn in place of the list (issue 1140). */
  const [historyOf, setHistoryOf] = useState<SourceAccount | null>(null);
  const choiceOpenedFrom = useRef<HTMLElement | null>(null);
  const askedFrom = useRef<HTMLElement | null>(null);
  /**
   * The window itself, which the focus goes back to once a disconnect has
   * taken the row's menu with the row.
   */
  const list = useRef<HTMLDivElement>(null);
  /** The card whose phone is being connected with a texted code, and what to focus when it closes (issue 1335). */
  const [connectingPhone, setConnectingPhone] = useState<PhoneConnector | null>(null);
  const phoneOpenedFrom = useRef<HTMLElement | null>(null);
  const queryClient = useQueryClient();
  const changeConnection = useChangeConnection();
  const offerToUndo = useUndo();
  const checkNow = useCheckConnectionNow(workspaceId);
  /** What pressing *Check now* last came to, said where the person is looking (issue 1143). */
  const [checkNowNote, setCheckNowNote] = useState<{ ok: boolean; text: string } | null>(null);
  /** The check *Check now* asked for, until its history line says it ended, and the note says so (issue 1720). */
  const [checking, setChecking] = useState<CheckAsked | null>(null);
  useCheckEnding(
    workspaceId,
    checking,
    (note) => {
      setCheckNowNote(note);
      setChecking(null);
    },
    // Still awaited: said, so a slow or stopped check reads apart from one at work.
    setCheckNowNote,
  );

  const registered = (registry.data?.connectors ?? []).map((connector): Card => ({
      id: connector.id,
      name: connector.displayName,
      text: connector.cardText,
      choice: connector.choice,
      names: connector.names,
      pulled: connector.pulled,
      asksOwnAlias: connector.asksOwnAlias,
      textedCode: connector.textedCode,
    }));
  /** The connector's own sentence for why it refused, where the listing holds one for the code. */
  const refusalGiven = because
    ? Object.entries(
        registry.data?.connectors.find((connector) => connector.id === because.connectorId)?.refusals ?? {},
      ).find(([code]) => code === because.code)?.[1]
    : undefined;
  const cards = registered;
  const connected = data?.sourceAccounts ?? [];
  // Opened on the connection's history once its row has been read, and the request is then used up (`onHistoryShown`).
  useEffect(() => {
    if (!historyOfId) return;
    const wanted = data?.sourceAccounts.find((account) => account.id === historyOfId);
    if (!wanted) return;
    setHistoryOf(wanted);
    onHistoryShown?.();
  }, [historyOfId, data, onHistoryShown]);
  /**
   * Saying "nothing connected" is a claim about what this Workspace holds, so
   * it needs an answer to have arrived: `?? []` would make a failed read look
   * like an empty workspace.
   */
  const answered = data !== undefined;
  const listFailed = Boolean(error) && !answered;
  const beingDisconnected = connected.find((account) => account.id === disconnecting);
  const failingCount = connected.filter((account) => account.failingBecause).length;
  /** Read once per render, so every card says its time against the same moment. */
  const now = Date.now();

  const startDisconnecting = (account: SourceAccount, openedFrom: HTMLElement | null) => {
    askedFrom.current = openedFrom;
    setDisconnecting(account.id);
  };

  const openHistory = (account: SourceAccount) => {
    setCheckNowNote(null);
    setHistoryOf(account);
  };

  /**
   * Asks for the connection's check at once, and says so at the click. A request
   * that did not reach the server takes the note back and says so in its place;
   * one that did says what it found - a check started, or one already waiting
   * or running - until the check ends, or says it is taking long
   * (`useCheckEnding`).
   */
  const pressCheckNow = (account: SourceAccount) => {
    setCheckNowNote({ ok: true, text: `Checking ${account.displayName} now.` });
    setChecking(null);
    checkNow.mutate(account.id, {
      onSuccess: (answer) => {
        if (!answer.at) return;
        const asked = { sourceAccountId: account.id, name: account.displayName, since: answer.at, status: answer.status };
        setCheckNowNote(checkWaitingNote(asked, 0));
        setChecking(asked);
      },
      onError: () => setCheckNowNote({ ok: false, text: 'That did not reach the server. Try again.' }),
    });
  };

  const stopAsking = () => setDisconnecting(null);

  /**
   * Closing drops the disconnect being asked about as well as shutting the
   * window, so what the tabs unmount is never a question left half-answered.
   */
  const close = () => {
    stopAsking();
    setAsking(null);
    setChangingChoice(null);
    setConnectingPhone(null);
    setHistoryOf(null);
    setCheckNowNote(null);
    setChecking(null);
    onClose();
  };

  /**
   * Leaves the application for the source, and comes back to this Workspace
   * with this window open over it - a whole-page navigation like signing in,
   * rather than a popup nothing else in this app uses.
   */
  const connectRegistered = (connectorId: string, answer?: ConnectAnswer) => {
    // Into a new Workspace: made first, then connected into with the same answers (issue 2203).
    // A refusal stops here with the window open and the name still typed.
    if (answer?.newWorkspace) {
      if (makingWorkspace.current) return;
      makingWorkspace.current = true;
      const name = answer.newWorkspace;
      const newId = uuidv7();
      sendCommand({
        name: 'create_workspace',
        payload: { commandId: uuidv7(), issuedAt: new Date().toISOString(), workspaceId: newId, panelId: uuidv7(), name },
      }).then(
        () => {
          // Coming back to this window with Back (a restored page) must leave Connect usable again.
          window.addEventListener('pageshow', () => (makingWorkspace.current = false), { once: true });
          window.location.assign(connectPath(newId, connectorId, answer));
        },
        (failure: unknown) => {
          makingWorkspace.current = false;
          offerToUndo({ what: `“${name}” was not added. ${whyNotDone(failure)}` });
        },
      );
      return;
    }
    window.location.assign(connectPath(workspaceId, connectorId, answer));
  };
  /** What a connected row's connector asks, where it asks anything - and so whether the row offers *Change…*. */
  const choiceOf = (connectorId: string): ConnectorChoice | undefined =>
    registry.data?.connectors.find((connector) => connector.id === connectorId)?.choice;
  /** What a connected row's connector is called in Settings, which is not always what one of its Items is called. */
  const connectorNameOf = (connectorId: string): string | undefined =>
    registry.data?.connectors.find((connector) => connector.id === connectorId)?.displayName;
  /** The number a connected row's connector has a phone text, where it connects phones (issue 1335). */
  const textToOf = (connectorId: string): string | undefined =>
    registry.data?.connectors.find((connector) => connector.id === connectorId)?.textedCode?.textTo;
  /** How a connected row's connector speaks of names, where it reports any - which also offers *Change…* (issue 1146). */
  const namesOf = (connectorId: string): ConnectorNames | undefined =>
    registry.data?.connectors.find((connector) => connector.id === connectorId)?.names;
  /** The mailbox this Workspace already holds, which makes connecting another one ask where it goes (issue 2203). */
  const mailboxHeld = connected.find((account) => namesOf(account.connectorId) !== undefined);
  /** Whether a connected row's connector asks for your Cockpit alias - which also offers *Change…* (issue 1760). */
  const asksOwnAliasOf = (connectorId: string): boolean =>
    registry.data?.connectors.find((connector) => connector.id === connectorId)?.asksOwnAlias === true;
  /**
   * What a connected row says it was granted, in its connector's words
   * ("Read pasted Teams links: connecting Teams asks for no read permission",
   * issue 1754): what it holds, then what it was refused where it holds
   * something. Nothing for a connection holding nothing, or made before this.
   */
  const grantedSentences = (account: { connectorId: string; granted: readonly string[] | null }): string[] => {
    const held = account.granted ?? [];
    if (held.length === 0) return [];
    const permissions = registry.data?.connectors.find((connector) => connector.id === account.connectorId)?.permissions ?? [];
    return permissions.flatMap((one) => {
      const said = held.includes(one.code) ? one.granted : one.withheld;
      return said ? [said] : [];
    });
  };
  /**
   * What picking a source does from Add connection, or Connect on a card that
   * asks something: a phone asks for its number, every other source opens its
   * Connect window - the sentence, then its question where it has one.
   */
  const connectCard = (card: Card, openedFrom: HTMLElement | null) => {
    if (card.textedCode) {
      phoneOpenedFrom.current = openedFrom;
      setConnectingPhone({ id: card.id, displayName: card.name, textTo: card.textedCode.textTo });
    } else {
      askingOpenedFrom.current = openedFrom;
      setAsking({ ...card });
    }
  };
  /**
   * Signs a failing row in again through its connector: the question first
   * where it asks one, starting at the row's own answer, and the same trip as
   * Connect - which stores the new sign-in on the same row, ending what said
   * it was failing (issue 944).
   */
  const reconnect = (account: SourceAccount, openedFrom: HTMLElement | null) => {
    const card = registered.find((one) => one.id === account.connectorId);
    if (!card) return;
    if (card.choice || card.names || card.pulled || card.asksOwnAlias) {
      askingOpenedFrom.current = openedFrom;
      setAsking({
        ...card,
        startAt: account.follows,
        startFilesByName: account.filesByName,
        startDueInDays: account.dueInDays,
        startOwnAlias: account.ownAlias,
        reconnecting: true,
      });
    } else connectRegistered(card.id);
  };

  /**
   * Disconnects at the click: the question closes and the card is gone at once.
   * Refused, the card comes back and the undo bar says why.
   */
  const disconnect = (account: SourceAccount) => {
    changeConnection({
      name: 'disconnect_source_account',
      payload: { commandId: uuidv7(), issuedAt: new Date().toISOString(), workspaceId, sourceAccountId: account.id },
    }).catch((failure: unknown) => {
      offerToUndo({ what: `“${account.displayName}” was not disconnected. ${whyNotDone(failure)}` });
    });
    setDisconnecting(null);
  };

  return (
    <ManageWindow
      title={`Connections of ${workspaceName}`}
      open={open}
      onClose={close}
      returnFocusTo={returnFocusTo}
      ref={list}
    >
      {historyOf ? (
        <ConnectionHistory
          workspaceId={workspaceId}
          account={historyOf}
          namesNoun={namesOf(historyOf.connectorId)?.noun}
          onCheckNow={() => pressCheckNow(historyOf)}
          checkNowPending={checkNow.isPending}
          checkNowNote={checkNowNote}
          onBack={() => {
            setHistoryOf(null);
            setCheckNowNote(null);
            list.current?.focus();
          }}
        />
      ) : (
        <>
          <p className="mt-1 text-sm text-ink-soft">Everything that brings items into Cockpit.</p>
          {mail && <EmailToCockpit held={mail} guest={guest} />}
          <SettingsPanel
            name="Workspace"
            className={mail ? 'mt-6' : 'mt-4'}
            flush
            header={
              <>
                <div className="flex flex-wrap items-center gap-2">
                  <p className="text-sm font-semibold text-ink-strong">Workspace</p>
                  {picker}
                </div>
                <p className="text-xs text-ink-faint">
                  The accounts this workspace is connected to. No other workspace sees them.
                </p>
              </>
            }
          >
          <div className="px-4 pb-4">

          {outcome === 'connected' && (
            <p role="status" className="pt-3 text-sm text-ink-soft">
              Connected.
            </p>
          )}
          {outcome === 'refused' && (
            <p role="alert" className="pt-3 text-sm text-over-ink">
              {refusalGiven ?? REFUSED}
            </p>
          )}

          {/* A header that says how things stand, and adds from one button; the Settings
              pane scrolls the whole section, so the list has no scroll box of its own
              (issue 1349). */}
          <div className="mt-5 flex items-center gap-3">
            <p className="flex-1 text-sm text-ink-soft">
              {answered && (
                <>
                  <span className="font-semibold text-ink-strong">{connected.length}</span> connected
                  {failingCount > 0 && (
                    <>
                      {' · '}
                      <span className="font-semibold text-over-ink">
                        {failingCount} {failingCount === 1 ? 'needs' : 'need'} attention
                      </span>
                    </>
                  )}
                </>
              )}
            </p>
            {answered &&
              connected.length > 0 &&
              (guest ? (
                <span className="shrink-0 text-sm text-ink-faint">{GUEST_SENTENCE}</span>
              ) : (
                <AddConnection cards={cards} onPick={connectCard} />
              ))}
          </div>
          <section className="mt-3">
            <ul className="flex flex-col gap-3">
              {connected.map((account) => {
                const failing = Boolean(account.failingBecause);
                const noun = namesOf(account.connectorId)?.noun;
                const textTo = textToOf(account.connectorId);
                // A failing row of a connector this environment can sign in to:
                // signing in again is what ends it (issue 944).
                const canReconnect =
                  failing && !guest && registered.some((card) => card.id === account.connectorId);
                return (
                  <li
                    key={account.id}
                    className={`relative overflow-hidden rounded-xl border bg-surface p-4 shadow-sm transition-shadow hover:shadow-md ${failing ? 'border-over/40' : 'border-shade/10'}`}
                  >
                    {failing && <span aria-hidden className="absolute inset-y-0 left-0 w-1 bg-over" />}
                    <div className="flex items-start gap-4">
                      <SourceMark connectorId={account.connectorId} />
                      <div className="min-w-0 flex-1">
                        <div className="flex items-center gap-2">
                          <p className="truncate text-[15px] font-semibold text-ink-strong">{account.displayName}</p>
                          <StatusPill account={account} />
                        </div>
                        <p className="text-xs text-ink-faint">
                          {sourceLine(account, names, connectorNameOf(account.connectorId))}
                        </p>
                        <div className="mt-2 flex flex-wrap items-center gap-1.5">
                          {account.follows && <Chip>{account.followsLabel ?? account.follows}</Chip>}
                          {account.filesByName && noun && <Chip>Files by {noun}</Chip>}
                          {grantedSentences(account).map((said) => (
                            <Chip key={said}>{said}</Chip>
                          ))}
                          {account.dueInDays != null && (
                            <Chip>{`Due ${account.dueInDays} ${account.dueInDays === 1 ? 'day' : 'days'} after`}</Chip>
                          )}
                          {/* Your Cockpit alias, by name (issue 1760). */}
                          {account.ownAlias && <Chip>{`Alias ${account.ownAlias}`}</Chip>}
                          {/* A connected phone says which number to text, since that is what it is for (issue 1335). */}
                          {textTo !== undefined && (
                            <span className="text-xs text-ink-faint">Text {textTo} to add a note</span>
                          )}
                          {account.lastTestedAt ? (
                            <span
                              className="text-xs text-ink-faint"
                              title={dateTimeLabel(account.lastTestedAt)}
                            >
                              {account.follows ? 'Checked' : 'Worked'} {whenCaptured(account.lastTestedAt, now)}
                            </span>
                          ) : (
                            !account.pulled &&
                            textTo === undefined && (
                              <span className="text-xs text-ink-faint">Sends to Cockpit as it happens</span>
                            )
                          )}
                        </div>
                        {failing && (
                          <div className="mt-3 flex items-center gap-3 rounded-lg bg-over/10 px-3 py-2">
                            {/* A connection that keeps a history opens it from here, where its checks
                                say when it began failing (issue 1140); one that keeps none is plain text. */}
                            {account.keepsHistory ? (
                              <button
                                type="button"
                                onClick={() => openHistory(account)}
                                className="min-w-0 flex-1 text-left text-sm text-over-ink underline-offset-2 hover:underline"
                              >
                                {account.failingBecause}
                              </button>
                            ) : (
                              <p className="min-w-0 flex-1 text-sm text-over-ink">{account.failingBecause}</p>
                            )}
                            {canReconnect && (
                              <button
                                type="button"
                                onClick={(event) => reconnect(account, event.currentTarget)}
                                className="shrink-0 rounded-md bg-over-deep px-3 py-1 text-sm font-medium text-white hover:opacity-90"
                              >
                                Reconnect
                              </button>
                            )}
                          </div>
                        )}
                      </div>
                      <div className="flex shrink-0 items-center gap-0.5">
                        {account.pulled && !guest && (
                          <IconButton label={`Check ${account.displayName} now`} onClick={() => pressCheckNow(account)}>
                            <path d="M20 11a8 8 0 1 0-2.3 5.7M20 4v7h-7" />
                          </IconButton>
                        )}
                        {account.keepsHistory && (
                          <IconButton label={`History of ${account.displayName}`} onClick={() => openHistory(account)}>
                            <path d="M12 7v5l3 2M3 12a9 9 0 1 0 3-6.7L3 8M3 3v5h5" />
                          </IconButton>
                        )}
                        {!guest && (
                          <RowMenu
                            label={`Actions for ${account.displayName}`}
                            entries={[
                              ...(canReconnect
                                ? [
                                    {
                                      label: 'Reconnect',
                                      onSelect: (openedFrom: HTMLElement | null) => reconnect(account, openedFrom),
                                    },
                                  ]
                                : []),
                              // Its check made due at once, and when it was checked and
                              // why it failed (issues 1143, 1140).
                              ...(account.pulled
                                ? [{ label: 'Check now', onSelect: () => pressCheckNow(account) }]
                                : []),
                              ...(account.keepsHistory
                                ? [{ label: 'History…', onSelect: () => openHistory(account) }]
                                : []),
                              // The connector's own choice, changed without signing in
                              // again (issue 942).
                              ...(choiceOf(account.connectorId) ||
                              namesOf(account.connectorId) ||
                              account.pulled ||
                              asksOwnAliasOf(account.connectorId)
                                ? [
                                    {
                                      label: 'Change…',
                                      onSelect: (openedFrom: HTMLElement | null) => {
                                        choiceOpenedFrom.current = openedFrom;
                                        setChangingChoice(account);
                                      },
                                    },
                                  ]
                                : []),
                              {
                                label: 'Disconnect',
                                destructive: true,
                                onSelect: (openedFrom) => startDisconnecting(account, openedFrom),
                              },
                            ]}
                          />
                        )}
                      </div>
                    </div>
                  </li>
                );
              })}
            </ul>
            {beingDisconnected && (
              <DeleteQuestion
                open
                question={`Disconnect ${beingDisconnected.displayName}? ${
                  // A phone has no sign-in to forget (issue 1335).
                  textToOf(beingDisconnected.connectorId) !== undefined
                    ? 'Cockpit forgets the number.'
                    : 'Cockpit forgets the sign-in it was connected with.'
                }`}
                confirmLabel={`Yes, disconnect ${beingDisconnected.displayName}`}
                confirmText="Disconnect"
                returnFocusTo={askedFrom.current}
                onCancel={stopAsking}
                onConfirm={() => disconnect(beingDisconnected)}
              />
            )}
            {listFailed && (
              <div className="py-4">
                <LoadFailure error={error} onRetry={() => void refetch()} />
              </div>
            )}
            {answered && connected.length === 0 && !isFetching && (
              <p className="py-4 text-sm text-ink-faint">Nothing connected yet. Add one below.</p>
            )}
            {checkNowNote && (
              <p
                role={checkNowNote.ok ? 'status' : 'alert'}
                className={`py-2 text-sm ${checkNowNote.ok ? 'text-ink-soft' : 'text-over-ink'}`}
              >
                {checkNowNote.text}
              </p>
            )}
          </section>

          {/* Once anything is connected, adding is the header's button; before, a gallery of what
              can be connected. Not drawn while the list is still being read, which would show
              it to a Workspace that has connections. */}
          {(answered ? connected.length === 0 : listFailed) && (
            <>
              <h3 className="mt-4 text-sm font-semibold text-ink-strong">Add a connection</h3>
              <div className="mt-2 divide-y divide-shade/10 rounded-lg border border-shade/10">
                {cards.map((card) => (
                  <div key={card.id} className="flex items-center gap-3 px-3 py-2.5">
                    <SourceMark connectorId={card.id} />
                    <div className="min-w-0 flex-1">
                      <p className="text-sm font-semibold text-ink-strong">{card.name}</p>
                      <p className="text-xs text-ink-faint">{card.text}</p>
                    </div>
                    {guest ? (
                      <span className="shrink-0 text-sm text-ink-faint">{GUEST_SENTENCE}</span>
                    ) : (
                      <button
                        type="button"
                        // Two rows both reading "Connect" need two names for anyone
                        // not reading them side by side - a screen reader, or a test.
                        aria-label={`Connect ${card.name}`}
                        onClick={(event) => {
                          // A connector that asks nothing leaves at once from here; picked from the
                          // header's menu it opens its window first, so the person is told what it is.
                          if (card.textedCode || card.choice || card.names || card.pulled || card.asksOwnAlias) connectCard(card, event.currentTarget);
                          else connectRegistered(card.id);
                        }}
                        className="shrink-0 rounded-md bg-accent px-3 py-1 text-xs font-medium text-on-accent hover:bg-accent-hover disabled:opacity-50"
                      >
                        Connect
                      </button>
                    )}
                  </div>
                ))}
              </div>
            </>
          )}
          </div>
          </SettingsPanel>
        </>
      )}

      <ConnectWithChoice
        connector={
          asking
            ? {
                displayName: asking.name,
                text: asking.text,
                choice: asking.choice,
                names: asking.names,
                startAt: asking.startAt,
                startFilesByName: asking.startFilesByName,
                pulled: asking.pulled,
                startDueInDays: asking.startDueInDays,
                asksOwnAlias: asking.asksOwnAlias,
                startOwnAlias: asking.startOwnAlias,
                intoWorkspace:
                  asking.names && mailboxHeld && !asking.reconnecting
                    ? { name: workspaceName, mailbox: mailboxHeld.displayName }
                    : undefined,
              }
            : null
        }
        onConnect={(answer) => asking && connectRegistered(asking.id, answer)}
        onClose={() => setAsking(null)}
        returnFocusTo={askingOpenedFrom.current}
      />

      <ConnectPhone
        connector={connectingPhone}
        workspaceId={workspaceId}
        onConnected={() => void queryClient.invalidateQueries({ queryKey: ['sourceAccounts', workspaceId] })}
        onClose={() => setConnectingPhone(null)}
        returnFocusTo={phoneOpenedFrom.current}
      />

      <ChangeConnectionChoice
        account={changingChoice}
        choice={changingChoice ? (choiceOf(changingChoice.connectorId) ?? null) : null}
        names={changingChoice ? (namesOf(changingChoice.connectorId) ?? null) : null}
        pulled={changingChoice?.pulled === true}
        asksOwnAlias={changingChoice ? asksOwnAliasOf(changingChoice.connectorId) : false}
        workspaceId={workspaceId}
        returnFocusTo={choiceOpenedFrom.current}
        onClose={() => setChangingChoice(null)}
      />

      <CloseWindow />
    </ManageWindow>
  );
}
