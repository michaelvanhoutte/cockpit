import { useId, useState } from 'react';
import * as Dialog from '@radix-ui/react-dialog';
import {
  DUE_IN_DAYS_MAX,
  DUE_IN_DAYS_MIN,
  NAME_MAX_LENGTH,
  ownAliasSchema,
  uuidv7,
  type RegisteredConnector,
  type SourceAccount,
} from '@cockpit/shared';
import { whyNotDone } from '../api/queries';
import { useChangeConnection } from '../api/sourceAccounts';
import { useUndo } from '../undo';
import { Segmented } from './Segmented';

/** What a connector asks once per connection: its question and the options that answer it (issue 942). */
export type ConnectorChoice = NonNullable<RegisteredConnector['choice']>;

const DIALOG_CLASS =
  'fixed z-floating left-1/2 top-[calc(1rem_+_var(--edge-top))] max-h-[calc(100dvh-2rem_-_var(--edge-top))] flex w-[min(32rem,calc(100vw-2rem))] -translate-x-1/2 flex-col rounded-lg border border-shade/10 bg-surface p-5 shadow-lg md:top-1/2 md:-translate-y-1/2';

/** The question and its options, as connecting asks them and as *Change…* asks them again. */
function ChoiceQuestion({
  choice,
  value,
  onChange,
}: {
  choice: ConnectorChoice;
  value: string;
  onChange: (value: string) => void;
}) {
  const noteId = useId();
  return (
    <>
      <p className="pt-4 text-sm">{choice.question}</p>
      <Segmented
        label={choice.question}
        name="connection-choice"
        options={choice.options}
        value={value}
        onChange={onChange}
        className="mt-1 flex-wrap"
        describedBy={choice.note ? noteId : undefined}
      />
      {choice.note && (
        <p id={noteId} className="pt-1.5 text-sm text-ink-faint">
          {choice.note}
        </p>
      )}
    </>
  );
}

/**
 * The mark as one choice of two cards, for a connector whose manifest says its
 * two options are a mark and the names that sort mail (issue 2211). The mark is
 * first and the default. Every word comes from the manifest, so this names no
 * source.
 */
export type ConnectorModes = NonNullable<ConnectorChoice['modes']>;

/** The manifest's two modes where the connector has them and its options carry both. */
function mailModes(choice: ConnectorChoice | undefined | null): ConnectorModes | null {
  const modes = choice?.modes;
  if (!choice || !modes) return null;
  const held = (value: string) => choice.options.some((option) => option.value === value);
  return held(modes.mark.value) && held(modes.name.value) ? modes : null;
}

/** The mail app's own mark, drawn as each app draws it: a yellow star, or a red flag. */
function Mark({ drawn, on }: { drawn: 'star' | 'flag'; on: boolean }) {
  if (drawn === 'flag') {
    return (
      <svg viewBox="0 0 16 16" className={`h-3.5 w-3.5 shrink-0 ${on ? 'text-mail-flag' : 'text-ink-faint/40'}`} aria-hidden>
        <path d="M3 1.5v13" stroke="currentColor" strokeWidth="1.5" />
        <path d="M3.5 2h9l-2 3.5 2 3.5h-9z" fill={on ? 'currentColor' : 'none'} stroke="currentColor" strokeWidth="1.2" />
      </svg>
    );
  }
  return (
    <svg viewBox="0 0 16 16" className={`h-3.5 w-3.5 shrink-0 ${on ? 'text-mail-star' : 'text-ink-faint/40'}`} aria-hidden>
      <path
        d="M8 1.5l1.9 4.1 4.5.5-3.4 3 1 4.4L8 11.2 4 13.5l1-4.4-3.4-3 4.5-.5z"
        fill={on ? 'currentColor' : 'none'}
        stroke="currentColor"
        strokeWidth="1.2"
        strokeLinejoin="round"
      />
    </svg>
  );
}

/** A name as its app draws it: a grey chip, or a coloured tag. */
function NameChip({ drawn, name }: { drawn: 'chip' | 'tag'; name: string }) {
  return drawn === 'tag' ? (
    <span className="inline-flex shrink-0 items-center gap-1 rounded-sm bg-mail-tag/20 px-1.5 text-[11px] text-ink-strong">
      <span className="h-2 w-2 rounded-sm bg-mail-tag" />
      {name}
    </span>
  ) : (
    <span className="shrink-0 rounded-sm bg-shade/15 px-1.5 text-[11px] text-ink-strong">{name}</span>
  );
}

/** One line of a mailbox: mark, subject, name. */
function MailRow({
  modes,
  marked,
  name,
  subject,
}: {
  modes: ConnectorModes;
  marked: boolean;
  name?: string | undefined;
  subject: string;
}) {
  return (
    <span className="flex w-full shrink-0 items-center gap-1.5 rounded-sm border border-shade/15 bg-field px-1.5 py-1 text-[11px] sm:w-48">
      <Mark drawn={modes.mark.drawn} on={marked} />
      <span className="min-w-0 flex-1 truncate text-ink-strong">{subject}</span>
      {name && <NameChip drawn={modes.name.drawn} name={name} />}
    </span>
  );
}

/** Where the mail ends up in Cockpit, or that it stays out. */
function Lands({ where, why }: { where: string | null; why: string }) {
  return (
    <span className="flex min-w-0 items-center gap-2 pl-2 sm:pl-0">
      <span className="shrink-0 text-ink-faint" aria-hidden>
        →
      </span>
      <span className="flex min-w-0 flex-col">
        {where ? (
          <span className="self-start rounded-sm border border-accent/50 bg-accent-tint px-1.5 py-0.5 text-[11px] font-medium text-accent-deep">
            {where}
          </span>
        ) : (
          <span className="text-[11px] text-ink-faint line-through decoration-ink-faint/60">not brought in</span>
        )}
        <span className="text-[10px] leading-tight text-ink-faint">{why}</span>
      </span>
    </span>
  );
}

function MarkChoice({
  modes,
  appName,
  value,
  onChange,
}: {
  modes: ConnectorModes;
  /** The mail app the rows are drawn from, as the connector names itself. */
  appName: string;
  value: string;
  onChange: (value: string) => void;
}) {
  const { mark, name } = modes;
  const cards = [
    {
      value: mark.value,
      title: mark.title,
      fits: mark.fits,
      rows: [
        { marked: true, name: 'Bills', subject: 'Invoice March', where: 'Bills panel', why: 'you have a Bills panel' },
        { marked: true, name: undefined, subject: 'Lunch on Friday?', where: 'Inbox', why: `no ${name.word}` },
        { marked: false, name: 'Bills', subject: 'Receipt', where: null, why: `not ${mark.marked}` },
      ],
    },
    {
      value: name.value,
      title: name.title,
      fits: name.fits,
      rows: [
        { marked: false, name: 'Bills', subject: 'Invoice March', where: 'Bills panel', why: 'you have a Bills panel' },
        { marked: false, name: 'Holiday', subject: 'Flights to Rome', where: null, why: 'you have no Holiday panel' },
      ],
    },
  ];
  return (
    <fieldset className="pt-4">
      <legend className="text-sm">What should Cockpit bring in?</legend>
      <div className="mt-2 flex flex-col gap-2">
        {cards.map((card) => {
          const picked = card.value === value;
          return (
            <label
              key={card.value}
              className={`flex cursor-pointer items-start gap-3 rounded-md border p-3 text-sm ${
                picked ? 'border-accent bg-accent-tint' : 'border-shade/15 hover:border-shade/30'
              }`}
            >
              <input
                type="radio"
                name="mail-mode"
                value={card.value}
                checked={picked}
                onChange={() => onChange(card.value)}
                className="mt-1"
              />
              <span className="min-w-0 flex-1">
                <span className="block font-medium text-ink-strong">{card.title}</span>
                <span className="block text-ink-faint">{card.fits}</span>
                <span className="mt-2 flex flex-col gap-1.5">
                  <span className="flex items-center gap-2 text-[10px] font-medium uppercase tracking-wide text-ink-faint">
                    <span className="sm:w-48 sm:shrink-0">In {appName}</span>
                    <span className="hidden w-3 shrink-0 sm:block" />
                    <span className="hidden sm:block">In Cockpit</span>
                  </span>
                  {card.rows.map((row) => (
                    <span key={row.subject} className="flex flex-col gap-1 sm:flex-row sm:items-center sm:gap-2">
                      <MailRow modes={modes} marked={row.marked} name={row.name} subject={row.subject} />
                      <Lands where={row.where} why={row.why} />
                    </span>
                  ))}
                </span>
              </span>
            </label>
          );
        })}
      </div>
    </fieldset>
  );
}

/** The connector being connected, as the question needs to name it. */
interface Asked {
  displayName: string;
  /** The connector's own sentence, said above its question - for a connector that asks nothing, the whole of what the window says. */
  text?: string | undefined;
  /** What the connector asks, where it asks a question. */
  choice?: ConnectorChoice | undefined;
  /** How the connector speaks of names, where it reports any: the tick box is drawn when present (issue 1147). */
  names?: ConnectorNames | undefined;
  /** The option to start at - a reconnect's own choice - where it is one of the options. */
  startAt?: string | undefined;
  /** Whether the tick box starts ticked - a reconnected row's own value; unticked on a first Connect. */
  startFilesByName?: boolean | undefined;
  /** Whether the connector is pulled: the due date tick box is drawn when it is (issue 1409). */
  pulled?: boolean | undefined;
  /** The days a reconnected row holds, which start the due date tick box ticked at that number; none on a first Connect. */
  startDueInDays?: number | null | undefined;
  /** Whether the connector asks for your Cockpit alias: the field is drawn when it does (issue 1760). */
  asksOwnAlias?: boolean | undefined;
  /** The alias a reconnected row holds, which the field starts at; empty on a first Connect. */
  startOwnAlias?: string | null | undefined;
  /** Asked where this Workspace already holds a mailbox and a new one is being connected: whether it goes into a Workspace of its own (issue 2203). */
  intoWorkspace?: { name: string; mailbox: string } | undefined;
}

/** What the person answered before Connect leaves: each part is present only where the connector asked it. */
export interface ConnectAnswer {
  choice?: string;
  filesByName?: boolean;
  /** Days after it arrives each Item is due, or `null` for none (issue 1409). */
  dueInDays?: number | null;
  /** Your Cockpit alias, or `null` for none (issue 1760). */
  ownAlias?: string | null;
  /** The name of a new Workspace to connect into, in place of this one (issue 2203). */
  newWorkspace?: string;
}

/**
 * Where a second mailbox goes, asked only where this Workspace already holds
 * one. A Workspace is a whole context, so the line says when a separate one
 * is worth it (issue 2203).
 */
function WhichWorkspace({
  into,
  value,
  onChange,
  name,
  onName,
  refused,
}: {
  into: { name: string; mailbox: string };
  value: 'this' | 'new';
  onChange: (value: 'this' | 'new') => void;
  name: string;
  onName: (name: string) => void;
  refused: boolean;
}) {
  const id = useId();
  return (
    <div className="pt-4">
      <p className="text-sm">
        {into.name} already has {into.mailbox}. Put this one beside it, or in a new Workspace?
      </p>
      <Segmented
        label="Which Workspace"
        name="connection-workspace"
        options={[
          { value: 'this', label: `Into ${into.name}` },
          { value: 'new', label: 'A new Workspace' },
        ]}
        value={value}
        onChange={(picked) => onChange(picked as 'this' | 'new')}
        className="mt-1 flex-wrap"
        describedBy={`${id}-why`}
      />
      <p id={`${id}-why`} className="pt-1.5 text-sm text-ink-faint">
        Same job? Keep it in {into.name}: one list, sorted onto the same Panels. A new Workspace is a separate context
        with its own mail, Dashboards and Panels, nothing shared, switched with the tabs at the top. Pick it when this
        mail is a different life, like a second employer or a customer you work for as a contractor.
      </p>
      {value === 'new' && (
        <div className="pt-3">
          <label htmlFor={id} className="text-sm">
            Name of the new Workspace
          </label>
          <input
            id={id}
            value={name}
            maxLength={NAME_MAX_LENGTH}
            onChange={(event) => onName(event.target.value)}
            placeholder="Work, Personal, a customer…"
            aria-invalid={refused}
            aria-describedby={refused ? `${id}-refused` : undefined}
            className="mt-1 block w-full min-w-0 rounded-md border border-shade/20 bg-field px-2 py-1 text-sm text-ink-strong focus:border-accent focus:outline-none"
          />
          {refused && (
            <p id={`${id}-refused`} role="alert" className="pt-1 text-sm text-over-ink">
              Give the new Workspace a name.
            </p>
          )}
        </div>
      )}
    </div>
  );
}

/**
 * The step before the source ("Ask a connection's one choice on connecting,
 * and change it later", issue 942): the connector's own question, and for a
 * connector that reports names whether it files by them ("Ask on Connect
 * whether a mail connection files by label or category", issue 1147), answered
 * before Connect leaves, the answers riding the address to the sign-in that
 * carries them back. Starts at the connector's first option and unticked every
 * time it opens, or at a reconnected row's own values.
 *
 * **Nested over `ManageConnections`'s window**, so Cancel leaves the
 * connections list exactly where it was.
 */
export function ConnectWithChoice({
  connector,
  onConnect,
  onClose,
  returnFocusTo,
}: {
  /** The connector being connected; absent, the window is shut. */
  connector: Asked | null;
  /** Leaves for the source with the option picked. */
  onConnect: (answer: ConnectAnswer) => void;
  onClose: () => void;
  returnFocusTo?: HTMLElement | null;
}) {
  return (
    <Dialog.Root open={connector !== null} onOpenChange={(nowOpen) => !nowOpen && onClose()}>
      <Dialog.Portal>
        <Dialog.Overlay className="fixed inset-0 z-floating bg-scrim/30" />
        <Dialog.Content
          data-sheet=""
          onCloseAutoFocus={(event) => {
            if (!returnFocusTo) return;
            event.preventDefault();
            returnFocusTo.focus();
          }}
          className={DIALOG_CLASS}
        >
          {/* Its own component, so the choice starts at the first option every time the window opens. */}
          {connector && <Question connector={connector} onConnect={onConnect} />}
        </Dialog.Content>
      </Dialog.Portal>
    </Dialog.Root>
  );
}

function Question({ connector, onConnect }: { connector: Asked; onConnect: (answer: ConnectAnswer) => void }) {
  const { choice, names } = connector;
  const modes = mailModes(choice);
  // A mail connection asks only which mode, starting at the mark; the due date and alias wait for Change….
  const pulled = modes ? false : connector.pulled;
  const asksOwnAlias = modes ? false : connector.asksOwnAlias;
  const [value, setValue] = useState(
    choice &&
      (choice.options.find((option) => option.value === connector.startAt)?.value ??
        modes?.mark.value ??
        choice.options[0]!.value),
  );
  const [filesByName, setFilesByName] = useState(connector.startFilesByName ?? false);
  const dueDate = useDueDate(connector.startDueInDays ?? null);
  const alias = useOwnAlias(connector.startOwnAlias ?? null);
  const [where, setWhere] = useState<'this' | 'new'>('this');
  const [newName, setNewName] = useState('');
  const [nameRefused, setNameRefused] = useState(false);
  return (
    <>
      <div className="min-h-0 flex-1 overflow-y-auto">
        <Dialog.Title className="text-base font-semibold">Connect {connector.displayName}</Dialog.Title>
        <Dialog.Description className="sr-only">Choose before signing in.</Dialog.Description>
        {connector.text && !modes && <p className="pt-2 text-sm text-ink-faint">{connector.text}</p>}
        {connector.intoWorkspace && (
          <WhichWorkspace
            into={connector.intoWorkspace}
            value={where}
            onChange={setWhere}
            name={newName}
            onName={(typed) => {
              setNewName(typed);
              setNameRefused(false);
            }}
            refused={nameRefused}
          />
        )}
        {modes && value !== undefined ? (
          <MarkChoice modes={modes} appName={connector.displayName} value={value} onChange={setValue} />
        ) : (
          choice && value !== undefined && <ChoiceQuestion choice={choice} value={value} onChange={setValue} />
        )}
        {asksOwnAlias && <OwnAlias {...alias} />}
        {names && !modes && <FilesByName names={names} checked={filesByName} onChange={setFilesByName} />}
        {pulled && <GivesADueDate {...dueDate} />}
        {modes && <p className="pt-3 text-sm text-ink-faint">You can change this, and add a due date, later.</p>}
      </div>
      <div data-sheet-actions="" className="flex justify-end gap-2 pt-4">
        <Dialog.Close className="shrink-0 rounded-md border border-shade/10 px-3 py-1.5 text-sm text-ink-soft hover:bg-accent-tint hover:text-accent-deep">
          Cancel
        </Dialog.Close>
        <button
          type="button"
          // Leaves the application, as every Connect does - unless the days typed are not a number of days, or the alias is not an address.
          onClick={() => {
            const dueInDays = pulled ? dueDate.answer() : null;
            const ownAlias = asksOwnAlias ? alias.answer() : null;
            if (dueInDays === 'refused' || ownAlias === 'refused') return;
            const intoNew = connector.intoWorkspace !== undefined && where === 'new';
            if (intoNew && newName.trim() === '') {
              setNameRefused(true);
              return;
            }
            onConnect({
              ...(intoNew ? { newWorkspace: newName.trim() } : {}),
              ...(choice && typeof value === 'string' ? { choice: value } : {}),
              // Both modes file by name whatever the box said, so a mail connection stores it on.
              ...(names ? { filesByName: modes ? true : filesByName } : {}),
              ...(pulled ? { dueInDays } : {}),
              ...(asksOwnAlias ? { ownAlias } : {}),
            });
          }}
          className="shrink-0 rounded-md bg-accent px-3 py-1.5 text-sm font-medium text-on-accent hover:bg-accent-hover"
        >
          Connect
        </button>
      </div>
    </>
  );
}

/** How a connector that reports names speaks of them (issue 1146). */
export type ConnectorNames = NonNullable<RegisteredConnector['names']>;

/** The name the example line files by: one a person might well have given a Panel. */
const EXAMPLE_NAME = 'Customer Atlas';

/**
 * Whether the connection files what it brings in on the Panel named after its
 * label or category, in the connector's own noun, with the one faint line
 * saying what that does and when it does not (issue 1146).
 */
function FilesByName({
  names,
  checked,
  onChange,
}: {
  names: ConnectorNames;
  checked: boolean;
  onChange: (checked: boolean) => void;
}) {
  return (
    <div className="pt-4">
      <label className="flex items-start gap-2 text-sm">
        <input
          type="checkbox"
          checked={checked}
          onChange={(event) => onChange(event.target.checked)}
          className="mt-0.5"
          aria-describedby="files-by-name-example"
        />
        File it on the panel named after its {names.noun}
      </label>
      <p id="files-by-name-example" className="pl-6 pt-1 text-sm text-ink-faint">
        So {names.example} {EXAMPLE_NAME} lands on the {EXAMPLE_NAME} panel instead of the Inbox. A {names.noun} that
        matches no panel, or panels on two dashboards, leaves it in the Inbox.
      </p>
    </div>
  );
}

/** The days the tick box offers when it is ticked on a connection that holds none. */
const DAYS_TO_START_AT = 3;

/**
 * The due date tick box and its number, held together: ticked at the days a row
 * holds or unticked, and the number as typed so that a half-typed one is not
 * rewritten under the cursor. `answer` is what Save or Connect sends - none
 * where unticked, the days where they are a whole number in range, and
 * `refused` (shown beside the field) where they are not (issue 1409).
 */
function useDueDate(held: number | null) {
  const [on, setOn] = useState(held !== null);
  const [days, setDays] = useState(String(held ?? DAYS_TO_START_AT));
  const [refused, setRefused] = useState(false);
  const answer = (): number | null | 'refused' => {
    if (!on) return null;
    const typed = days.trim();
    const asked = /^\d+$/.test(typed) ? Number(typed) : NaN;
    if (asked >= DUE_IN_DAYS_MIN && asked <= DUE_IN_DAYS_MAX) {
      setRefused(false);
      return asked;
    }
    setRefused(true);
    return 'refused';
  };
  return {
    on,
    days,
    refused,
    onTick: (ticked: boolean) => {
      setOn(ticked);
      setRefused(false);
    },
    onDays: (typed: string) => {
      setDays(typed);
      setRefused(false);
    },
    answer,
  };
}

/**
 * Whether the connection gives each Item it brings in a due date a set number
 * of days after the day it arrives, with the one faint line saying why and what
 * comes first (issue 1409). The days are asked only once the box is ticked.
 */
function GivesADueDate({
  on,
  days,
  refused,
  onTick,
  onDays,
}: {
  on: boolean;
  days: string;
  refused: boolean;
  onTick: (ticked: boolean) => void;
  onDays: (typed: string) => void;
}) {
  return (
    <div className="pt-4">
      <label className="flex items-start gap-2 text-sm">
        <input
          type="checkbox"
          checked={on}
          onChange={(event) => onTick(event.target.checked)}
          className="mt-0.5"
          aria-describedby="gives-a-due-date-why"
        />
        Give it a due date
      </label>
      {on && (
        <div className="flex flex-wrap items-center gap-x-2 gap-y-1 pl-6 pt-1.5 text-sm">
          <input
            type="number"
            inputMode="numeric"
            min={DUE_IN_DAYS_MIN}
            max={DUE_IN_DAYS_MAX}
            step={1}
            value={days}
            onChange={(event) => onDays(event.target.value)}
            aria-label="Days after it arrives"
            aria-invalid={refused}
            aria-describedby={refused ? 'gives-a-due-date-refused' : undefined}
            // 8px wider than the design's 56px: three digits clear the spin buttons.
            className="w-16 rounded-md border border-shade/20 bg-field px-2 py-1 text-right text-sm text-ink-strong focus:border-accent focus:outline-none"
          />
          <span>days after it arrives</span>
          {refused && (
            <span id="gives-a-due-date-refused" role="alert" className="text-over-ink">
              Use a whole number from {DUE_IN_DAYS_MIN} to {DUE_IN_DAYS_MAX}.
            </span>
          )}
        </div>
      )}
      <p id="gives-a-due-date-why" className="pl-6 pt-1 text-sm text-ink-faint">
        So you are reminded to follow up. A date the message names, or one you set, comes first.
      </p>
    </div>
  );
}

/**
 * Your Cockpit alias as typed, held with whether it was refused: `answer` is
 * what Save or Connect sends - none where the field is empty, the address
 * trimmed where it is one, and `refused` (shown beside the field) where it is
 * not (issue 1760).
 */
function useOwnAlias(held: string | null) {
  const [typed, setTyped] = useState(held ?? '');
  const [refused, setRefused] = useState(false);
  const answer = (): string | null | 'refused' => {
    const trimmed = typed.trim();
    const ok = trimmed === '' || ownAliasSchema.safeParse(trimmed).success;
    setRefused(!ok);
    if (!ok) return 'refused';
    return trimmed === '' ? null : trimmed;
  };
  return {
    typed,
    refused,
    onType: (text: string) => {
      setTyped(text);
      setRefused(false);
    },
    answer,
  };
}

/**
 * Your Cockpit alias on the mailbox, optional, with the one faint line saying
 * what it does (issue 1760): mail from it is yours, so a mail to it alone comes
 * in To do and one with anyone else on it waits for their reply.
 */
function OwnAlias({ typed, refused, onType }: { typed: string; refused: boolean; onType: (text: string) => void }) {
  const id = useId();
  return (
    <div className="pt-4">
      <label htmlFor={id} className="text-sm">
        Your Cockpit alias
      </label>
      <input
        id={id}
        type="email"
        inputMode="email"
        autoComplete="off"
        spellCheck={false}
        value={typed}
        onChange={(event) => onType(event.target.value)}
        placeholder="cockpit@example.com"
        aria-invalid={refused}
        aria-describedby={refused ? `${id}-why ${id}-refused` : `${id}-why`}
        className="mt-1 block w-full min-w-0 rounded-md border border-shade/20 bg-field px-2 py-1 text-sm text-ink-strong focus:border-accent focus:outline-none"
      />
      {refused && (
        <p id={`${id}-refused`} role="alert" className="pt-1 text-sm text-over-ink">
          Use an email address, or leave it empty.
        </p>
      )}
      <p id={`${id}-why`} className="pt-1 text-sm text-ink-faint">
        Optional. Mail from it counts as yours: sent to it alone, it comes in To do; with anyone else on it, it waits for
        their reply.
      </p>
    </div>
  );
}

/**
 * *Change…* on a connected row: the connector's own question again, starting at
 * the choice held now, and - for a connector that reports names - whether it
 * files by them, at the value held now; nothing to sign in to. **A form, not a
 * question**: nothing is sent until Save, Save with nothing changed sends
 * nothing, and Cancel, Escape and pressing outside close it without asking.
 * **Save closes it at the click** and the row says what changed at once ("Show a
 * connection change the moment you make it", issue 1369); a change the server
 * refuses puts the row back and says why in the undo bar.
 */
export function ChangeConnectionChoice({
  account,
  choice,
  names = null,
  appName = '',
  pulled = false,
  asksOwnAlias = false,
  workspaceId,
  onClose,
  returnFocusTo,
}: {
  /** The row it was opened from; absent, the window is shut. */
  account: SourceAccount | null;
  /** What its connector asks, where it asks anything. */
  choice: ConnectorChoice | null;
  /** How its connector speaks of names, where it reports any. */
  names?: ConnectorNames | null;
  /** What its connector calls itself, which the cards say their mailbox rows are in (issue 2211). */
  appName?: string;
  /** Whether its connector is pulled, which offers the due date (issue 1409). */
  pulled?: boolean;
  /** Whether its connector asks for your Cockpit alias (issue 1760). */
  asksOwnAlias?: boolean;
  workspaceId: string;
  onClose: () => void;
  returnFocusTo?: HTMLElement | null;
}) {
  return (
    <Dialog.Root
      open={account !== null && (choice !== null || names !== null || pulled || asksOwnAlias)}
      onOpenChange={(nowOpen) => !nowOpen && onClose()}
    >
      <Dialog.Portal>
        <Dialog.Overlay className="fixed inset-0 z-floating bg-shade/30" />
        <Dialog.Content
          data-sheet=""
          onCloseAutoFocus={(event) => {
            if (!returnFocusTo) return;
            event.preventDefault();
            returnFocusTo.focus();
          }}
          className={DIALOG_CLASS}
        >
          {account && (choice || names || pulled || asksOwnAlias) && (
            <Changing
              account={account}
              choice={choice}
              names={names}
              appName={appName}
              pulled={pulled}
              asksOwnAlias={asksOwnAlias}
              workspaceId={workspaceId}
              onClose={onClose}
            />
          )}
        </Dialog.Content>
      </Dialog.Portal>
    </Dialog.Root>
  );
}

function Changing({
  account,
  choice,
  names,
  appName,
  pulled,
  asksOwnAlias,
  workspaceId,
  onClose,
}: {
  account: SourceAccount;
  choice: ConnectorChoice | null;
  names: ConnectorNames | null;
  appName: string;
  pulled: boolean;
  asksOwnAlias: boolean;
  workspaceId: string;
  onClose: () => void;
}) {
  // A value no longer among the options reads as the first, which Save then sets.
  const heldNow = !choice
    ? undefined
    : choice.options.some((option) => option.value === account.follows)
      ? account.follows!
      : choice.options[0]!.value;
  const [value, setValue] = useState(heldNow);
  const modes = mailModes(choice);
  const [filesByName, setFilesByName] = useState(account.filesByName);
  // `?? null`: a row drawn from a read before this field reads as none.
  const heldDays = account.dueInDays ?? null;
  const dueDate = useDueDate(heldDays);
  // `?? null`, as for the days.
  const heldAlias = account.ownAlias ?? null;
  const alias = useOwnAlias(heldAlias);
  const changeConnection = useChangeConnection();
  const offerToUndo = useUndo();

  const save = () => {
    // Refused beside the field, and nothing sent, while the days are not a number of days or the alias not an address.
    const dueInDays = pulled ? dueDate.answer() : heldDays;
    const ownAlias = asksOwnAlias ? alias.answer() : heldAlias;
    if (dueInDays === 'refused' || ownAlias === 'refused') return;
    const envelope = { issuedAt: new Date().toISOString(), workspaceId, sourceAccountId: account.id };
    const refused = (failure: unknown) => {
      offerToUndo({ what: `“${account.displayName}” was not changed. ${whyNotDone(failure)}` });
    };
    // Each half is its own change, so one the server refuses does not undo the other.
    if (choice && value !== undefined && value !== account.follows) {
      changeConnection({
        name: 'set_connection_choice',
        payload: { ...envelope, commandId: uuidv7(), choice: value },
      }).catch(refused);
    }
    // The two cards file by name always, so the box they replaced is never sent.
    if (names && !modes && filesByName !== account.filesByName) {
      changeConnection({
        name: 'set_connection_files_by_name',
        payload: { ...envelope, commandId: uuidv7(), filesByName },
      }).catch(refused);
    }
    if (pulled && dueInDays !== heldDays) {
      changeConnection({
        name: 'set_connection_due_in_days',
        payload: { ...envelope, commandId: uuidv7(), dueInDays },
      }).catch(refused);
    }
    if (asksOwnAlias && ownAlias !== heldAlias) {
      changeConnection({
        name: 'set_connection_own_alias',
        payload: { ...envelope, commandId: uuidv7(), ownAlias },
      }).catch(refused);
    }
    onClose();
  };

  return (
    <>
      <div className="min-h-0 flex-1 overflow-y-auto">
        <Dialog.Title className="text-base font-semibold">Change {account.displayName}</Dialog.Title>
        <Dialog.Description className="sr-only">Choose again without signing in.</Dialog.Description>
        {modes && value !== undefined ? (
          <MarkChoice modes={modes} appName={appName} value={value} onChange={setValue} />
        ) : (
          choice && value !== undefined && <ChoiceQuestion choice={choice} value={value} onChange={setValue} />
        )}
        {names && !modes && <FilesByName names={names} checked={filesByName} onChange={setFilesByName} />}
        {pulled && <GivesADueDate {...dueDate} />}
        {asksOwnAlias && <OwnAlias {...alias} />}
      </div>
      <div data-sheet-actions="" className="flex justify-end gap-2 pt-4">
        <Dialog.Close className="shrink-0 rounded-md border border-shade/10 px-3 py-1.5 text-sm text-ink-soft hover:bg-accent-tint hover:text-accent-deep">
          Cancel
        </Dialog.Close>
        <button
          type="button"
          onClick={save}
          className="shrink-0 rounded-md bg-accent px-3 py-1.5 text-sm font-medium text-on-accent hover:bg-accent-hover"
        >
          Save
        </button>
      </div>
    </>
  );
}
