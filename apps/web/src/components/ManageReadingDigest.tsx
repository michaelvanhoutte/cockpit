import { useContext, useEffect, useRef, useState } from 'react';
import { useQueryClient } from '@tanstack/react-query';
import { CATEGORY_LENGTH, categoryKey, uuidv7 } from '@cockpit/shared';
import {
  DIGEST_CATEGORIES_MOST,
  DIGEST_MOST,
  DIGEST_OUTSIDE_DEFAULT,
  DIGEST_WANTS_LENGTH,
  type DigestPage,
  type DigestSource,
} from '@cockpit/shared/digest';
import type { SetDigestSettingsCommand } from '@cockpit/shared/digest-commands';
import { digestPageKey, useAskForALook, useDigestPage } from '../api/digest';
import { useSendCommand, whyNotDone, type CommandArgs } from '../api/queries';
import { deviceTimeZone } from '../deviceTimeZone';
import { useIsOffline } from '../offline';
import { InSettings } from './ManageWindow';
import { SettingsPanel } from './SettingsPanel';

/**
 * Settings › Reading digest ("Reading digest: there is nowhere to say what to read…", issue 2445): what to read, how many
 * stories a day, where they go, which newsletters in the Workspace's mailboxes are read, and whether it is on.
 *
 * **Before it is turned on, everything is a draft** that *Turn on* sends whole; once it is on, each setting is sent when it is
 * finished (on leaving the box, on Enter, or on a pick), alone, so a second tab's change to another setting is not written
 * over. A newsletter is added or taken off at once either way.
 *
 * **The words on screen name no connector**: what a mailbox is called comes with the page, from its connector's manifest.
 * **Nothing of it is saved on the device** (`api/digest.ts`).
 */
export default function ManageReadingDigest({ workspaceId, picker }: { workspaceId: string; picker: React.ReactNode }) {
  const offline = useIsOffline();
  const page = useDigestPage(workspaceId);
  const askForALook = useAskForALook(workspaceId);
  /** How the look this opening asked for was answered, and for which Workspace, so a page read before it is not taken for a mailbox with nothing in it. */
  const [answer, setAnswer] = useState<{ workspaceId: string; ok: boolean } | null>(null);
  // Where nothing can read newsletters, none is looked through: the page says so (`canRead`, issue 2446).
  const canRead = page.data?.canRead;
  const look = canRead === false ? 'unavailable' : answer?.workspaceId !== workspaceId ? 'asking' : answer.ok ? 'answered' : 'refused';

  // Opening the page, or another Workspace's, asks for a look through each mailbox not looked through this hour.
  useEffect(() => {
    if (offline || canRead !== true) return;
    void askForALook().then(
      () => setAnswer({ workspaceId, ok: true }),
      () => setAnswer({ workspaceId, ok: false }),
    );
  }, [askForALook, offline, workspaceId, canRead]);

  return (
    <section className="flex min-h-full flex-1 flex-col">
      <div className="flex flex-wrap items-center gap-2">
        <h3 className="text-base font-semibold">Reading digest for</h3>
        {picker}
      </div>
      {offline ? (
        <p className="mt-3 text-sm text-ink-soft">The reading digest needs a connection. Go online to change it.</p>
      ) : page.data ? (
        <Form key={workspaceId} workspaceId={workspaceId} page={page.data} look={look} />
      ) : page.isError ? (
        <p role="alert" className="mt-3 text-sm text-over-ink">
          The reading digest could not be read. Try again in a moment.
        </p>
      ) : (
        <p className="mt-3 text-sm text-ink-faint">Loading…</p>
      )}
    </section>
  );
}

/** A setting's draft: it follows what the server holds until the person has typed in it. */
function useDraft<T>(saved: T, same: (a: T, b: T) => boolean = (a, b) => a === b) {
  const [value, setValue] = useState(saved);
  const edited = useRef(false);
  useEffect(() => {
    if (!edited.current) setValue((now) => (same(now, saved) ? now : saved));
    // eslint-disable-next-line react-hooks/exhaustive-deps -- `same` is a pure comparison, not a dependency
  }, [saved]);
  return {
    value,
    type: (next: T) => {
      edited.current = true;
      setValue(next);
    },
    /** Typed in since it was last sent, so only that is ever sent. */
    dirty: () => edited.current,
    /** Sent: the draft follows the server again. */
    settled: () => {
      edited.current = false;
    },
    /** The send was refused: what is typed is still to be sent. */
    unsent: () => {
      edited.current = true;
    },
  };
}

const sameList = (a: string[], b: string[]) => a.length === b.length && a.every((one, at) => one === b[at]);

function Form({ workspaceId, page, look }: { workspaceId: string; page: DigestPage; look: 'asking' | 'answered' | 'refused' | 'unavailable' }) {
  const queryClient = useQueryClient();
  const send = useSendCommand();
  const inSettings = useContext(InSettings);
  const saved = page.digest;
  const on = saved?.on === true;
  const [failed, setFailed] = useState<string | null>(null);

  const wants = useDraft(saved?.wants ?? '');
  const most = useDraft(String(saved?.most ?? DIGEST_MOST.default));
  const outside = useDraft(String(saved?.outside ?? DIGEST_OUTSIDE_DEFAULT));
  const categories = useDraft(saved?.categories ?? [], sameList);
  const [typedCategory, setTypedCategory] = useState('');
  /** Which newsletters this tab has just added or taken off, drawn until the server's answer is read. */
  const [flipped, setFlipped] = useState<ReadonlyMap<string, boolean>>(new Map());
  useEffect(() => setFlipped(new Map()), [page]);

  // Where the stories go: a Panel of items that is there, or a new one on a Dashboard that is there or a new one.
  const livePanel = saved?.panelId != null && page.panels.some((one) => one.panelId === saved.panelId) ? saved.panelId : null;
  const [panel, setPanel] = useState<string>(livePanel ?? (saved ? '' : 'new'));
  useEffect(() => {
    if (livePanel !== null) setPanel(livePanel);
  }, [livePanel]);
  const [dashboard, setDashboard] = useState<string>(page.dashboards[0]?.dashboardId ?? 'new');
  const newPanelId = useRef(uuidv7());
  const newDashboardId = useRef(uuidv7());

  const change = async (args: CommandArgs): Promise<boolean> => {
    setFailed(null);
    try {
      await send(args);
      await queryClient.invalidateQueries({ queryKey: digestPageKey(workspaceId) });
      return true;
    } catch (failure) {
      setFailed(whyNotDone(failure));
      return false;
    }
  };
  const envelope = () => ({ commandId: uuidv7(), issuedAt: new Date().toISOString(), workspaceId });
  const settings = (changed: Omit<SetDigestSettingsCommand, 'commandId' | 'issuedAt' | 'workspaceId'>) =>
    change({ name: 'set_digest_settings', payload: { ...envelope(), ...changed } });

  // Opening the page sends the device's time zone, only where it differs from the one kept.
  const zone = deviceTimeZone() ?? saved?.timeZone ?? 'UTC';
  useEffect(() => {
    if (saved && saved.timeZone !== zone) void settings({ timeZone: zone });
    // Once per opening of the page.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const mostNumber = wholeNumber(most.value, DIGEST_MOST.min, DIGEST_MOST.max);
  const outsideNumber = wholeNumber(outside.value, 0, mostNumber ?? DIGEST_MOST.max);
  const readCount = page.sources.filter((one) => flipped.get(one.id) ?? one.added).length;

  /** The Panel as the commands name it, or null where none is chosen. */
  const panelChoice = (): NonNullable<SetDigestSettingsCommand['panel']> | null => {
    if (panel === '') return null;
    if (panel !== 'new') return { kind: 'existing', panelId: panel };
    if (dashboard !== 'new') return { kind: 'new', panelId: newPanelId.current, dashboardId: dashboard };
    return { kind: 'new-dashboard', panelId: newPanelId.current, dashboardId: newDashboardId.current, dashboardName: freeName('Reading', page.dashboards.map((one) => one.name)) };
  };

  const missing = !page.canRead
    ? 'Newsletters cannot be read here: this environment has no key for Claude'
    : wants.value.trim() === ''
      ? 'Say what you want to read first'
      : readCount === 0
        ? 'Add a newsletter first'
        : panelChoice() === null
          ? 'Choose a Panel first'
          : mostNumber === null || outsideNumber === null
            ? 'Fix the numbers first'
            : null;

  const turnOn = async () => {
    const chosen = panelChoice();
    if (missing !== null || chosen === null || mostNumber === null || outsideNumber === null) return;
    const done = await change({
      name: 'turn_on_digest',
      payload: { ...envelope(), wants: wants.value.trim(), most: mostNumber, outside: outsideNumber, categories: categories.value, timeZone: zone, panel: chosen },
    });
    if (done) {
      newPanelId.current = uuidv7();
      newDashboardId.current = uuidv7();
    }
  };

  /** Once on, the words are required: a box emptied sends nothing, so the page says why instead of showing words the server does not hold. */
  const wordsEmptied = on && wants.value.trim() === '';
  const finishWants = () => {
    if (!on || !wants.dirty() || wordsEmptied) return;
    wants.settled();
    if (wants.value.trim() === (saved?.wants ?? '')) return;
    void settings({ wants: wants.value.trim() }).then((done) => {
      if (!done) wants.unsent();
    });
  };
  const finishNumbers = () => {
    const second = wholeNumber(outside.value, 0, DIGEST_MOST.max);
    if (mostNumber === null || second === null) return;
    // The second is never above the first: the first lowered under it lowers both, and the page shows it.
    const lowered = Math.min(second, mostNumber);
    if (lowered !== second) outside.type(String(lowered));
    if (!on || (!most.dirty() && !outside.dirty())) return;
    const changed: Omit<SetDigestSettingsCommand, 'commandId' | 'issuedAt' | 'workspaceId'> = {};
    if (mostNumber !== saved?.most) changed.most = mostNumber;
    if (lowered !== saved?.outside && mostNumber === saved?.most) changed.outside = lowered;
    const wasMost = most.dirty();
    const wasOutside = outside.dirty();
    most.settled();
    outside.settled();
    if (Object.keys(changed).length === 0) return;
    void settings(changed).then((done) => {
      if (done) return;
      if (wasMost) most.unsent();
      if (wasOutside) outside.unsent();
    });
  };
  const setCategories = (next: string[]) => {
    categories.type(next);
    if (!on) return;
    categories.settled();
    void settings({ categories: next });
  };
  const addCategory = () => {
    const word = typedCategory.trim();
    if (word === '' || word.length > CATEGORY_LENGTH || categories.value.length >= DIGEST_CATEGORIES_MOST) return;
    if (categories.value.some((one) => categoryKey(one) === categoryKey(word))) return setTypedCategory('');
    setTypedCategory('');
    setCategories([...categories.value, word]);
  };

  // Closing Settings, or picking another Workspace or section, removes the page without a blur, so what is typed and not yet
  // sent goes now, as Follow-ups does (`useDaysKept` in `ManageFollowUps.tsx`).
  const sendWhatIsTyped = useRef(() => undefined as void);
  useEffect(() => {
    sendWhatIsTyped.current = () => {
      finishWants();
      finishNumbers();
      addCategory();
    };
  });
  useEffect(() => () => sendWhatIsTyped.current(), []);

  const pickPanel = (value: string) => {
    setPanel(value);
    // A Panel that is there is used at once where it is on; a new one waits for *Make Panel*.
    if (on && value !== 'new' && value !== '') void settings({ panel: { kind: 'existing', panelId: value } });
  };
  const makePanel = async () => {
    const chosen = panelChoice();
    if (chosen === null || chosen.kind === 'existing') return;
    if (await settings({ panel: chosen })) {
      newPanelId.current = uuidv7();
      newDashboardId.current = uuidv7();
    }
  };

  const flip = async (source: DigestSource) => {
    const read = !(flipped.get(source.id) ?? source.added);
    setFlipped((now) => new Map(now).set(source.id, read));
    const done = await change({ name: 'set_newsletter_read', payload: { ...envelope(), sourceId: source.id, read } });
    if (!done) setFlipped((now) => new Map([...now].filter(([id]) => id !== source.id)));
  };

  const mailboxNames = [...new Set(page.mailboxes.map((one) => one.connectorName))];
  const where = mailboxNames.length === 0 ? 'mailbox' : mailboxNames.join(' and ');
  const looking = page.mailboxes.some((one) => one.looking);
  const failedLook = page.mailboxes.some((one) => one.failure !== null);
  const manyMailboxes = page.mailboxes.length > 1;

  if (!page.hasConnection) {
    return (
      <div className="mt-4">
        <p className="text-sm text-ink-soft">
          Every morning Cockpit picks the best stories from the newsletters in your mail. To read them, connect a mailbox that holds
          them to this Workspace.
        </p>
        <button
          type="button"
          onClick={() => inSettings?.goTo('connections')}
          className="mt-3 rounded-md bg-accent px-3 py-1.5 text-sm font-medium text-on-accent hover:bg-accent-hover"
        >
          Connections
        </button>
      </div>
    );
  }

  const pickedNew = panel === 'new';
  const panelLabel = (id: string) => page.panels.find((one) => one.panelId === id)?.label;
  return (
    <>
      <div className="mt-3 flex flex-col gap-0">
        {on ? (
          <div className="flex items-center gap-3 rounded-xl border border-shade/15 bg-surface px-4 py-3 shadow-sm">
            <div className="min-w-0 flex-1">
              <p className="text-sm text-ink-strong">
                {saved?.paused === null ? (
                  <>
                    <span className="font-semibold">On.</span> Ready every morning by 07:00.
                  </>
                ) : (
                  <>
                    <span className="font-semibold">Paused.</span>{' '}
                    {saved?.paused === 'panel-deleted' ? 'The Panel was deleted. Choose another.' : 'No mailbox that holds newsletters is connected.'}
                  </>
                )}
              </p>
              {saved?.last && <p className="mt-0.5 text-[13px] text-ink-soft">{lastDigestLine(saved.last, new Date())}</p>}
            </div>
            <button
              type="button"
              onClick={() => void change({ name: 'turn_off_digest', payload: envelope() })}
              className="shrink-0 rounded-md border border-shade/20 px-3 py-1.5 text-sm text-ink-soft hover:bg-accent-tint hover:text-accent-deep"
            >
              Turn off
            </button>
          </div>
        ) : (
          <p className="text-sm text-ink-soft">
            Every morning Cockpit picks the best stories from the newsletters you add below, and puts them on a Panel as Items.
          </p>
        )}

        <SettingsPanel name="Put the stories on">
          <select
            aria-label="Put the stories on"
            value={panel}
            onChange={(event) => pickPanel(event.target.value)}
            className="w-[340px] max-w-full rounded-md border border-shade/20 bg-field px-2 py-1.5 text-sm text-ink-strong"
          >
            {panel === '' && <option value="">Choose a Panel</option>}
            {!on && <option value="new">A new Panel named Digest</option>}
            {page.panels.map((one) => (
              <option key={one.panelId} value={one.panelId}>
                {one.label}
              </option>
            ))}
            {on && <option value="new">A new Panel named Digest</option>}
          </select>
          {pickedNew && (
            <div className="mt-3 flex flex-wrap items-center gap-2 text-sm">
              <label htmlFor="digest-dashboard">on the Dashboard</label>
              <select
                id="digest-dashboard"
                value={dashboard}
                onChange={(event) => setDashboard(event.target.value)}
                className="min-w-0 flex-1 rounded-md border border-shade/20 bg-field px-2 py-1.5 text-sm text-ink-strong"
              >
                {page.dashboards.map((one) => (
                  <option key={one.dashboardId} value={one.dashboardId}>
                    {one.name}
                  </option>
                ))}
                <option value="new">A new Dashboard named {freeName('Reading', page.dashboards.map((one) => one.name))}</option>
              </select>
              {on && (
                <button
                  type="button"
                  onClick={() => void makePanel()}
                  className="shrink-0 rounded-md bg-accent px-3 py-1.5 text-sm font-medium text-on-accent hover:bg-accent-hover"
                >
                  Make Panel
                </button>
              )}
            </div>
          )}
          {!pickedNew && panelLabel(panel) === undefined && panel !== '' && (
            <p className="mt-2 text-xs text-ink-faint">That Panel is not there any more.</p>
          )}
        </SettingsPanel>

        <SettingsPanel name="What you want to read, in your own words" hint="Cockpit picks the stories by this, and by your thumbs.">
          <textarea
            aria-label="What you want to read, in your own words"
            value={wants.value}
            maxLength={DIGEST_WANTS_LENGTH}
            rows={3}
            placeholder="For example: practical experience with coding agents, no funding news"
            onChange={(event) => wants.type(event.target.value)}
            onBlur={finishWants}
            aria-invalid={wordsEmptied}
            className="w-full resize-none rounded-md border border-shade/20 bg-field px-2 py-1.5 text-sm text-ink-strong focus:border-accent focus:outline-none"
          />
          {wordsEmptied && (
            <p role="alert" className="mt-2 text-sm text-over-ink">
              Say what you want to read. The words kept so far stay in use until you do.
            </p>
          )}
        </SettingsPanel>

        <SettingsPanel name="Stories a day">
          <div className="flex flex-wrap items-center gap-2 text-sm">
            <span>At most</span>
            <NumberBox label="Stories a day" value={most.value} least={DIGEST_MOST.min} most={DIGEST_MOST.max} invalid={mostNumber === null} onType={most.type} onDone={finishNumbers} />
            <span>of which up to</span>
            <NumberBox
              label="A little outside what you wrote"
              value={outside.value}
              least={0}
              most={mostNumber ?? DIGEST_MOST.max}
              invalid={outsideNumber === null}
              onType={outside.type}
              onDone={finishNumbers}
            />
            <span>a little outside what you wrote</span>
          </div>
          {(mostNumber === null || outsideNumber === null) && (
            <p role="alert" className="mt-2 text-sm text-over-ink">
              Use a whole number from {DIGEST_MOST.min} to {DIGEST_MOST.max}, and a second one no higher than the first.
            </p>
          )}
        </SettingsPanel>

        <SettingsPanel
          name="Newsletters"
          hint={`Found in this Workspace’s ${where}. Only the ones you add are read. Once they have been in a digest, they are marked as read in ${where}.`}
        >
          {(looking || (look === 'asking' && page.sources.length === 0)) && <p className="mb-2 text-sm text-ink-soft">Looking through your mail…</p>}
          {look === 'unavailable' && <p className="mb-2 text-sm text-ink-soft">Nothing is looked through here: this environment has no key for Claude.</p>}
          {look === 'refused' && (
            <p role="alert" className="mb-2 text-sm text-over-ink">
              Your mail could not be looked through. Try again in a moment.
            </p>
          )}
          {page.mailboxes
            .filter((one) => one.failure !== null)
            .map((one) => (
              <p key={`${one.connectorId}\0${one.externalAccountKey}`} role="alert" className="mb-2 text-sm text-over-ink">
                {one.connectorName}, {one.account}: {one.failure}
              </p>
            ))}
          {page.sources.length === 0 && look === 'answered' && !looking && !failedLook && (
            <p className="text-sm text-ink-soft">No newsletters were found in the last 30 days.</p>
          )}
          {page.sources.length > 0 && (
            <ul aria-label="Newsletters" className="-my-1 max-h-72 divide-y divide-shade/10 overflow-y-auto">
              {page.sources.map((one) => {
                const added = flipped.get(one.id) ?? one.added;
                const called = one.name || one.address;
                return (
                  <li key={one.id} className="flex items-center gap-3 py-2">
                    <div className="min-w-0 flex-1">
                      <p className="truncate text-sm font-medium text-ink-strong">
                        {called}
                        {manyMailboxes && <span className="ml-2 text-xs font-normal text-ink-faint">{one.account}</span>}
                      </p>
                      {one.latestSubject && <p className="truncate text-xs text-ink-soft">Latest: {one.latestSubject}</p>}
                    </div>
                    <button
                      type="button"
                      aria-pressed={added}
                      aria-label={`${added ? 'Added' : 'Add'} ${called}`}
                      onClick={() => void flip(one)}
                      className={`w-20 shrink-0 rounded-md px-2 py-1 text-sm ${added ? 'border border-accent bg-accent font-medium text-on-accent hover:bg-accent-hover' : 'border border-shade/20 text-ink-soft hover:bg-accent-tint'}`}
                    >
                      {added ? 'Added' : 'Add'}
                    </button>
                  </li>
                );
              })}
            </ul>
          )}
        </SettingsPanel>

        <SettingsPanel name="Categories" hint="Optional. Headings to file the stories under on the Panel. They don’t change which stories are picked.">
          <ul className="flex flex-wrap items-center gap-2">
            {categories.value.map((one) => (
              <li key={one} className="flex items-center gap-1 rounded-full bg-accent-tint px-2.5 py-1 text-sm text-accent-deep">
                {one}
                <button
                  type="button"
                  aria-label={`Remove ${one}`}
                  onClick={() => setCategories(categories.value.filter((other) => other !== one))}
                  className="leading-none hover:text-ink-strong"
                >
                  ×
                </button>
              </li>
            ))}
            <li>
              <input
                type="text"
                aria-label="Add a category"
                placeholder="Add a category"
                value={typedCategory}
                maxLength={CATEGORY_LENGTH}
                disabled={categories.value.length >= DIGEST_CATEGORIES_MOST}
                onChange={(event) => setTypedCategory(event.target.value)}
                onKeyDown={(event) => {
                  if (event.key !== 'Enter') return;
                  event.preventDefault();
                  addCategory();
                }}
                onBlur={addCategory}
                className="w-[150px] rounded-md border border-shade/20 bg-field px-2 py-1 text-sm text-ink-strong focus:border-accent focus:outline-none"
              />
            </li>
          </ul>
        </SettingsPanel>
      </div>

      {failed && (
        <p role="alert" className="mt-3 text-sm text-over-ink">
          {failed}
        </p>
      )}

      {!on && (
        <div className="sticky bottom-0 -mx-5 -mb-5 mt-auto flex items-center gap-3 border-t border-shade/10 bg-surface px-5 py-3">
          <p className="min-w-0 flex-1 text-sm text-ink-soft">{missing ?? 'Makes a first digest from the last 7 days'}</p>
          <button
            type="button"
            disabled={missing !== null}
            onClick={() => void turnOn()}
            className="shrink-0 rounded-md bg-accent px-4 py-1.5 text-sm font-medium text-on-accent hover:bg-accent-hover disabled:bg-shade/10 disabled:text-ink-faint"
          >
            Turn on
          </button>
        </div>
      )}
    </>
  );
}

/** When a digest ended, as a person says it: today, yesterday, or the day. */
function dayOf(at: string | null, now: Date): string {
  if (at === null) return 'today';
  const day = new Date(at);
  if (day.toDateString() === now.toDateString()) return 'today';
  const before = new Date(now);
  before.setDate(before.getDate() - 1);
  if (day.toDateString() === before.toDateString()) return 'yesterday';
  return new Intl.DateTimeFormat(undefined, { weekday: 'short', day: 'numeric', month: 'short' }).format(day);
}

const counted = (count: number, one: string, many: string) => `${count} ${count === 1 ? one : many}`;

/** The line under *On*: how the digest being made, or the last one, went (issue 2446). */
export function lastDigestLine(last: NonNullable<NonNullable<DigestPage['digest']>['last']>, now: Date): string {
  const missed = last.missed > 0 ? ` ${counted(last.missed, 'mailbox', 'mailboxes')} could not be looked through.` : '';
  if (last.state === 'making') {
    return last.first ? 'The first digest is being made from the last 7 days' : 'A digest is being made';
  }
  const day = dayOf(last.at, now);
  if (last.state === 'failed') {
    const why = last.failure ? `: ${last.failure.replace(/[.\s]+$/, '')}` : '';
    return `${day === 'today' ? 'This morning’s digest' : `The digest of ${day}`} could not be made${why}.${missed}`;
  }
  const stories = last.stories === 0 ? 'no stories' : `${counted(last.stories, 'story', 'stories')} from ${counted(last.newsletters, 'newsletter', 'newsletters')}`;
  return `Last digest: ${day}, ${stories}.${missed}`;
}

/** A whole number from `least` to `most`, or null for anything else typed. */
function wholeNumber(typed: string, least: number, most: number): number | null {
  if (!/^\d+$/.test(typed.trim())) return null;
  const number = Number(typed);
  return number >= least && number <= most ? number : null;
}

/** `name`, or `name 2` and on where that is taken, ignoring capitals. */
function freeName(name: string, taken: readonly string[]): string {
  const used = new Set(taken.map((one) => one.trim().toLowerCase()));
  for (let number = 1; ; number += 1) {
    const candidate = number === 1 ? name : `${name} ${number}`;
    if (!used.has(candidate.toLowerCase())) return candidate;
  }
}

function NumberBox({
  label,
  value,
  least,
  most,
  invalid,
  onType,
  onDone,
}: {
  label: string;
  value: string;
  least: number;
  most: number;
  invalid: boolean;
  onType: (typed: string) => void;
  onDone: () => void;
}) {
  return (
    <input
      type="number"
      inputMode="numeric"
      min={least}
      max={most}
      step={1}
      value={value}
      aria-label={label}
      aria-invalid={invalid}
      onChange={(event) => onType(event.target.value)}
      onBlur={onDone}
      onKeyDown={(event) => {
        if (event.key !== 'Enter') return;
        event.preventDefault();
        onDone();
      }}
      className="w-16 rounded-md border border-shade/20 bg-field px-2 py-1 text-right text-sm text-ink-strong focus:border-accent focus:outline-none"
    />
  );
}
