import { useEffect, useRef, useState } from 'react';
import * as Dialog from '@radix-ui/react-dialog';
import { useQuery } from '@tanstack/react-query';
import {
  CLAUDE_DESTINATIONS,
  CLAUDE_START_LIMIT,
  startRefusal,
  MAX_CLAUDE_LINK_LENGTH,
  CLAUDE_DESTINATION_NAMES,
  STARTS_SHOWN,
  claudeLinkFor,
  claudeOfferSchema,
  promptFor,
  promptPartsOf,
  sendPlanSchema,
  startIn,
  startLineChange,
  startWanted,
  startsOffered,
  uuidv7,
  withStart,
  type Attachment,
  type ClaudeDestination,
  type ClaudeOffer,
  type Item,
  type ProposedFrom,
} from '@cockpit/shared';
import { CommandRefused, api, refusal } from '../api/client';
import { useSendCommand, whyNotDone } from '../api/queries';
import { useUndo } from '../undo';
import { openClaude } from '../openClaude';
import { connectedAppsQuery } from '../api/connectedApps';
import { capturingApp, sourceNamed, type SourceNames } from '../itemSource';

/**
 * What the window opens on: the Item restated and the address of each of its
 * files, in one request ("Send to Claude: the prompt adds instructions nobody
 * asked for…", issue 2143). Read here rather than in `api/client.ts` with the
 * rest, for the reason `api/connectedApps.ts` keeps its reads: only this window
 * asks, and it is not the initial bundle's to carry (`bundle:budget`).
 */
async function fetchSendPlan(workspaceId: string, itemId: string, attachmentIds: readonly string[]) {
  const res = await api.v1.workspaces[':workspaceId'].items[':itemId']['send-plan'].$post({
    param: { workspaceId, itemId },
    json: { attachmentIds: [...attachmentIds] },
  });
  if (!res.ok) throw refusal('the item’s words', res.status);
  return sendPlanSchema.parse(await res.json());
}

/**
 * What a send offers after Claude has opened: to keep the line typed above the
 * Item's words as a start, once an earlier send asked the same ("Send to Claude: a
 * way of starting used on every send has to be typed every time…", issue 2144).
 * Read here for the reason `fetchSendPlan` is.
 */
async function fetchOffer(workspaceId: string, runId: string): Promise<ClaudeOffer['offer']> {
  const res = await api.v1.workspaces[':workspaceId']['claude-runs'][':runId'].offer.$post({ param: { workspaceId, runId } });
  if (!res.ok) throw refusal('the offer', res.status);
  return claudeOfferSchema.parse(await res.json()).offer;
}

/** What is still to be answered once the link has opened: keep the line as a start, or not. */
type Asking = { label: string; line: string; destination: ClaudeDestination; runIds: [string, string] };

/** What is still to be answered before Claude opens: the start's line was reworded in the prompt, *Just this once* or *Change it*. */
type Changing = { line: string };

/** Where the last folder sent to is remembered, per viewer - a convenience that works without it. */
const FOLDER_KEY = 'cockpit.claudeFolder';

function lastFolder(): string {
  try {
    return window.localStorage.getItem(FOLDER_KEY) ?? '';
  } catch {
    return '';
  }
}

function rememberFolder(folder: string): void {
  try {
    window.localStorage.setItem(FOLDER_KEY, folder);
  } catch {
    // Not remembered; typed again next time.
  }
}

/**
 * The review window over the screen ("Send an item to Cowork or Claude Code
 * with its prompt reviewed first", issue 1159): a Cowork | Code switch, a
 * folder, the prompt to edit, and what goes along. **Open in Code ↗** (or Cowork) records
 * the Run as *Sent* and only then opens Claude's desktop app with exactly this
 * prompt and folder, so a send the server refused opens nothing.
 *
 * **It opens on the Item restated** ("Send to Claude: the prompt adds
 * instructions nobody asked for…", issue 2143): the Item's words, more clearly,
 * in their own language, with nothing added, then a link to each of its files,
 * then the closing - and nothing else. The window says *Reading the item…* until
 * the one request that asks for both has answered, and the prompt is not shown
 * before: the textarea would otherwise be rewritten under the cursor. Where
 * Claude could not be asked, or the request failed, the prompt carries the Item's
 * own title and description, and the files are named where their links could
 * not be made.
 *
 * **An Item someone else sent says where it came from** after the start
 * (`promptFor`): its words are theirs.
 *
 * **Beside Cowork | Code, *Ask Claude to* offers one toggle per start saved for the
 * chosen destination** ("Send to Claude: a way of starting used on every send has to
 * be typed every time…", issue 2144; the approved window is the comment "POC B
 * source: the send window" on issue 2109): the most used first, four before *More*.
 * Clicking one puts its line at the top of the prompt, clicking it again takes it
 * out, another swaps it in and keeps what was edited, and switching destination
 * turns off a start saved for the other. The send button says what happens
 * (**Scope in Code ↗**, or **Open in Code ↗** with none on), and the start an Item
 * was last sent with is on again when the window opens there. Where no start was
 * on and a line was typed above the Item's words, the send records it, and once
 * the link has opened a small dialog of its own may ask whether to start items like
 * these with it from now on.
 *
 * **Cockpit picks a start per Item** ("Send to Claude: a saved start has to be switched
 * on by hand on every Item…", issue 2145): where the Item was never sent, the plan names
 * one (or none) and it is on and first among the toggles, its reason on hover. What the
 * Item's own latest send used, none included, comes before the pick, and a start pressed
 * here is the one that send records, so it sticks and joins the start's examples.
 * **Rewording a start's line in the prompt asks at send**, *Just this once* or *Change it*
 * (the line is replaced after the send); rewording only the Item's words asks nothing, and
 * a line taken out entirely sends as none.
 */
export function SendToClaudeWindow({
  item,
  workspaceId,
  attachments,
  onClose,
  returnFocusTo,
  sourceNames,
}: {
  item: Pick<Item, 'id' | 'title' | 'description' | 'source' | 'sender'>;
  workspaceId: string;
  attachments: readonly Pick<Attachment, 'id' | 'filename' | 'contentType'>[];
  onClose: () => void;
  returnFocusTo?: HTMLElement | null;
  sourceNames?: SourceNames;
}) {
  const send = useSendCommand();
  const offerToUndo = useUndo();
  // One Run id for this window: the prompt names it, and an Open pressed
  // twice is the same Run, not two.
  const [runId] = useState(() => uuidv7());
  // Code unless the person says Cowork, as the approved window opens (issue 2109, "POC B source: the send window").
  const [destinationSet, setDestination] = useState<ClaudeDestination | null>(null);
  // undefined: nobody has picked a start in this window; '' is none, picked by hand.
  const [picked, setPicked] = useState<string | undefined>(undefined);
  const [showAll, setShowAll] = useState(false);
  const [folder, setFolder] = useState(lastFolder);
  const [edited, setEdited] = useState<string | null>(null);
  // Sending: until the send is recorded. Naming: the link has opened and the offer is being asked for. Neither lets the controls change.
  const [sending, setSending] = useState(false);
  const [naming, setNaming] = useState(false);
  const [failed, setFailed] = useState<string | null>(null);
  const [asking, setAsking] = useState<Asking | null>(null);
  const [changing, setChanging] = useState<Changing | null>(null);

  const plan = useQuery({
    queryKey: ['sendPlan', item.id, runId],
    queryFn: () => fetchSendPlan(workspaceId, item.id, attachments.map((attachment) => attachment.id)),
    retry: false,
    // A link works for an hour, and the words are asked for once per opening: never reuse either from an earlier one.
    staleTime: Infinity,
    gcTime: 0,
    // A failed ask is not asked again under the person: a second paid call would rewrite the prompt they are reading.
    refetchOnWindowFocus: false,
    refetchOnReconnect: false,
    retryOnMount: false,
  });
  const ready = !plan.isPending;
  // The prompt is disabled until the words arrive, so autofocus finds nothing to take: focus it then, unless the person has already pressed a key or a button in the window (focus is theirs then).
  const promptBox = useRef<HTMLTextAreaElement>(null);
  const touched = useRef(false);
  const alive = useRef(true);
  useEffect(() => {
    alive.current = true;
    return () => {
      alive.current = false;
    };
  }, []);
  useEffect(() => {
    if (ready && !touched.current) promptBox.current?.focus();
  }, [ready]);
  const apps = useQuery(connectedAppsQuery);

  // Where an Item someone else sent came from; an app's capture is named by the app alone.
  const from: ProposedFrom | null =
    item.source === 'internal'
      ? null
      : { source: capturingApp(item) ?? sourceNamed(sourceNames, item.source), sender: item.source === 'mcp' ? null : item.sender };
  const linked = attachments.map((attachment) => ({ ...attachment, link: plan.data?.links[attachment.id] }));
  const promptItem = { words: plan.data?.restated ?? null, title: item.title, description: item.description, attachments: linked, runId, from };

  // The start that is on: the one picked here, else the one this Item was last sent with (none included), else Cockpit's pick, else none.
  // Its destination is the window's until Cowork | Code is pressed.
  const starts = plan.data?.starts ?? [];
  const wanted = starts.find((one) => one.id === (picked ?? (plan.data ? startWanted(plan.data) : ''))) ?? null;
  // The start this Item was last sent with, arriving after Cowork | Code was pressed, is not on where it would open elsewhere than it was saved.
  const start = wanted && (destinationSet === null || wanted.destination === destinationSet) ? wanted : null;
  const startId = start?.id ?? '';
  const destination: ClaudeDestination = destinationSet ?? start?.destination ?? 'code';
  const prompt = edited ?? promptFor({ ...promptItem, start: start?.line ?? null });
  // The starts saved for this destination, Cockpit's pick first and then the most used; the rest wait under More.
  const pick = plan.data?.pick ?? null;
  const offered = startsOffered(starts, destination, pick?.startId ?? null);

  /** Another start in place of the one there, or none (null): its line in place of the old one, the rest of the text kept. */
  const choose = (next: string) => {
    const chosen = starts.find((one) => one.id === next) ?? null;
    setPicked(next);
    // Where the window opened on the start's destination, turning the start off keeps that destination rather than falling back to Code.
    if (destinationSet === null) setDestination(destination);
    if (edited !== null) setEdited(withStart(edited, promptPartsOf(promptItem), start?.line ?? null, chosen?.line ?? null));
  };

  const name = CLAUDE_DESTINATION_NAMES[destination];
  const link = claudeLinkFor(destination, prompt.trim(), folder);
  const tooLong = link.length > MAX_CLAUDE_LINK_LENGTH;
  const busy = sending || naming;
  // While the question about a reworded line is asked, what it was asked about does not change under it.
  const locked = busy || changing !== null;
  const canOpen = ready && !busy && prompt.trim().length > 0 && !tooLong;
  // An app allowed only to read your Panels cannot report on a Run, so it is no app to follow the work.
  const noAppConnected = apps.data !== undefined && !apps.data.apps.some((app) => app.kind === 'captures');

  /**
   * `change` answers the question a reworded line asks: `once` sends the line as it stands and leaves the start, `replace`
   * also replaces the start's line once the send is recorded.
   */
  const open = async (change?: 'once' | 'replace') => {
    if (!canOpen) return;
    // What is above the Item's words now, against the start that is on: reworded asks once, taken out sends as none, and the Item's words alone ask nothing.
    const above = start ? startIn(prompt, promptPartsOf(promptItem), start.line) : '';
    const lineNow = start ? startLineChange(above, start.line) : 'same';
    if (lineNow === 'changed' && change === undefined) {
      setChanging({ line: above });
      return;
    }
    setChanging(null);
    setSending(true);
    setFailed(null);
    const chosen = folder.trim();
    // The start the send records: the one that is on, unless its line was taken out of the prompt, which is a send with none.
    const used = lineNow === 'removed' ? null : start;
    // A line typed above the Item's words where no start is on: what the offer to keep one is made from. A line that is no line (too long to be a start) is not recorded.
    const typed = start ? '' : startIn(prompt, promptPartsOf(promptItem), null);
    try {
      await send({
        name: 'send_item_to_claude',
        payload: {
          commandId: uuidv7(),
          issuedAt: new Date().toISOString(),
          workspaceId,
          itemId: item.id,
          runId,
          destination,
          folder: chosen,
          ...(used ? { startId: used.id } : typed !== '' && typed.length <= CLAUDE_START_LIMIT ? { typedLine: typed } : {}),
        },
      });
    } catch (failure) {
      setFailed(failure instanceof CommandRefused ? failure.message : 'That did not reach the server. Try again.');
      setSending(false);
      return;
    }
    rememberFolder(chosen);
    openClaude(claudeLinkFor(destination, prompt.trim(), chosen));
    setSending(false);
    // **Change it**, after the send: the start's line is the one just sent. The window closes at once; the change is on its way.
    if (used && change === 'replace') {
      send({
        name: 'save_claude_start',
        payload: {
          commandId: uuidv7(),
          issuedAt: new Date().toISOString(),
          workspaceId,
          startId: used.id,
          label: used.label,
          line: above,
          destination: used.destination,
          runIds: [],
        },
      }).catch((failure: unknown) => offerToUndo({ what: `“${used.label}” was not changed. ${whyNotDone(failure)}` }));
    }
    if (start || typed === '' || startRefusal(typed) !== null) return onClose();
    // Claude is open: what the typed line asked is named now, and where an earlier send asked the same, the line is offered as a start.
    setNaming(true);
    const offer = await fetchOffer(workspaceId, runId).catch(() => null);
    // The window may have been closed while the offer was asked for; a late answer must not close or reopen anything of the next one.
    if (!alive.current) return;
    if (offer) setAsking({ ...offer, destination });
    else onClose();
  };

  /** **Yes**: the line is kept as a start, named by the ask's label. The dialog closes at once; the change is on its way. */
  const keep = (offer: Asking) => {
    send({
      name: 'save_claude_start',
      payload: {
        commandId: uuidv7(),
        issuedAt: new Date().toISOString(),
        workspaceId,
        startId: uuidv7(),
        label: offer.label,
        line: offer.line,
        destination: offer.destination,
        runIds: offer.runIds,
      },
    }).catch((failure: unknown) => offerToUndo({ what: `“${offer.label}” was not kept as a start. ${whyNotDone(failure)}` }));
    onClose();
  };

  /** **No**: the pair is not offered again. */
  const decline = (offer: Asking) => {
    send({
      name: 'decline_claude_start',
      payload: { commandId: uuidv7(), issuedAt: new Date().toISOString(), workspaceId, runIds: offer.runIds },
    }).catch(() => undefined);
    onClose();
  };

  return (
    <Dialog.Root
      open
      onOpenChange={(stillOpen) => {
        if (!stillOpen && !sending) onClose();
      }}
    >
      <Dialog.Portal>
        <Dialog.Overlay className="fixed inset-0 z-floating bg-scrim/30" />
        <Dialog.Content
          aria-describedby={undefined}
          onKeyDownCapture={() => (touched.current = true)}
          onPointerDownCapture={() => (touched.current = true)}
          onCloseAutoFocus={(event) => {
            if (!returnFocusTo) return;
            event.preventDefault();
            returnFocusTo.focus();
          }}
          className={`fixed z-floating left-1/2 top-1/2 flex ${asking ? 'w-[min(28rem,calc(100vw-2rem))]' : 'h-[min(44rem,calc(100vh-2rem))] w-[min(40rem,calc(100vw-2rem))]'} -translate-x-1/2 -translate-y-1/2 flex-col overflow-y-auto rounded-lg border border-shade/10 bg-surface p-5 shadow-lg`}
        >
          <Dialog.Title className="truncate text-base font-semibold">{asking ? 'Sent to Claude' : <>Send “{item.title}” to Claude</>}</Dialog.Title>

          {asking ? (
            <div className="mt-4 flex flex-col gap-4 text-sm">
              <p>
                You asked Claude to {asking.label.toLowerCase()} twice now. Start items like these with “{asking.line}” from now on?
              </p>
              <div className="flex justify-end gap-2">
                <button type="button" onClick={() => decline(asking)} className="rounded-md border border-shade/10 px-3 py-1.5 text-ink-soft hover:bg-accent-tint">
                  No
                </button>
                <button autoFocus type="button" onClick={() => keep(asking)} className="milled rounded-md bg-accent px-4 py-1.5 font-medium text-on-accent hover:bg-accent-hover">
                  Yes
                </button>
              </div>
            </div>
          ) : (
          <form
            onSubmit={(event) => {
              event.preventDefault();
              void open();
            }}
            className="flex min-h-0 flex-1 flex-col"
          >
            <div className="mt-4 flex flex-wrap items-center gap-3">
              <div role="radiogroup" aria-label="Send to" className="inline-flex rounded-md border border-shade/10 p-0.5">
                {CLAUDE_DESTINATIONS.map((one) => (
                  <button
                    key={one}
                    type="button"
                    role="radio"
                    aria-checked={destination === one}
                    disabled={locked}
                    onClick={() => {
                      // A start saved for the other destination turns off: it would open where it was not saved.
                      if (start && start.destination !== one) choose('');
                      // The Item's last start, hidden while the other destination was set, does not turn itself on as the destination changes back.
                      else if (!start && wanted) setPicked('');
                      setDestination(one);
                    }}
                    className={`rounded px-3 py-1 text-sm ${destination === one ? 'bg-accent text-on-accent' : 'text-ink-soft hover:bg-accent-tint'}`}
                  >
                    {CLAUDE_DESTINATION_NAMES[one]}
                  </button>
                ))}
              </div>

              {offered.length > 0 && (
                <div role="group" aria-label="Ask Claude to" className="flex flex-wrap items-center gap-1.5 text-sm">
                  <span className="text-ink-soft">Ask Claude to</span>
                  {/* The start that is on is always drawn, even past the fourth, so what is pressed is never hidden under More. */}
                  {offered.filter((one, at) => showAll || at < STARTS_SHOWN || one.id === startId).map((one) => (
                    <button
                      key={one.id}
                      type="button"
                      aria-pressed={startId === one.id}
                      aria-label={one.label}
                      disabled={locked || !ready}
                      onClick={() => choose(startId === one.id ? '' : one.id)}
                      // Why Cockpit picked it, as text, for as long as it is Cockpit's pick that is on: nobody has picked here, and no earlier send decided.
                      title={pick && one.id === pick.startId && startId === one.id && picked === undefined ? `Picked by Cockpit${pick.why ? `: ${pick.why}` : ''}` : undefined}
                      className={`rounded-full border px-3 py-0.5 ${
                        startId === one.id ? 'border-accent bg-accent-tint text-accent-deep' : 'border-shade/15 text-ink-soft hover:bg-accent-tint'
                      }`}
                    >
                      {one.label}
                    </button>
                  ))}
                  {!showAll && offered.length > STARTS_SHOWN && (
                    <button type="button" onClick={() => setShowAll(true)} className="px-1 text-ink-faint underline hover:text-ink-soft">
                      More
                    </button>
                  )}
                </div>
              )}
            </div>

            <label className="mt-3 block text-sm text-ink-soft">
              Folder
              <input
                value={folder}
                disabled={locked}
                onChange={(event) => setFolder(event.target.value)}
                placeholder="C:\GitHub\Cockpit"
                maxLength={1000}
                className="mt-1 w-full rounded-md border border-shade/10 bg-field px-3 py-1.5 text-sm text-ink outline-none focus:border-accent focus:ring-2 focus:ring-accent-soft/40"
              />
            </label>

            <label className="mt-3 flex min-h-0 flex-1 flex-col text-sm text-ink-soft">
              Prompt
              <textarea
                ref={promptBox}
                value={ready ? prompt : ''}
                placeholder={ready ? undefined : 'Reading the item…'}
                disabled={locked || !ready}
                onChange={(event) => setEdited(event.target.value)}
                maxLength={100_000}
                className="mt-1 min-h-0 flex-1 resize-none rounded-md border border-shade/10 bg-field px-3 py-2 font-mono text-sm text-ink outline-none focus:border-accent"
              />
            </label>

            {noAppConnected ? (
              <p role="status" className="mt-3 rounded-md bg-due-soft px-3 py-2 text-sm text-due-ink">
                No app that captures is connected under Settings › Connected apps, so this row will not follow the work.
              </p>
            ) : (
              destination === 'cowork' && (
                <p role="status" className="mt-3 rounded-md bg-due-soft px-3 py-2 text-sm text-due-ink">
                  Cowork may not report back, so this row may not follow the work.
                </p>
              )
            )}

            {tooLong && (
              <p role="alert" className="pt-3 text-sm text-over-ink">
                This prompt is too long to open in Claude. Shorten it, or send the files by their links alone.
              </p>
            )}

            {failed && (
              <p role="alert" className="pt-3 text-sm text-over-ink">
                {failed}
              </p>
            )}

            {changing && start ? (
              <div role="alert" className="mt-4 rounded-md bg-accent-tint px-3 py-2 text-sm">
                <p>You changed how {start.label} starts. Use the new start just for this item, or from now on?</p>
                {startRefusal(changing.line) !== null && <p className="mt-1 text-over-ink">{startRefusal(changing.line)}</p>}
                <div className="mt-2 flex justify-end gap-2">
                  <button type="button" onClick={() => setChanging(null)} className="rounded-md px-3 py-1.5 text-ink-soft hover:bg-surface">
                    Back
                  </button>
                  <button
                    // The Open button that had focus is gone: focus lands on the choice that changes nothing saved.
                    autoFocus
                    type="button"
                    disabled={!canOpen}
                    onClick={() => void open('once')}
                    className="rounded-md border border-shade/10 bg-surface px-3 py-1.5 text-ink hover:bg-field disabled:opacity-50"
                  >
                    Just this once
                  </button>
                  <button
                    type="button"
                    disabled={!canOpen || startRefusal(changing.line) !== null}
                    onClick={() => void open('replace')}
                    className="milled rounded-md bg-accent px-3 py-1.5 font-medium text-on-accent hover:bg-accent-hover disabled:opacity-50"
                  >
                    Change it
                  </button>
                </div>
              </div>
            ) : (
              <div className="flex items-center justify-end gap-2 pt-4">
                <Dialog.Close
                  type="button"
                  disabled={sending}
                  className="shrink-0 rounded-md border border-shade/10 px-3 py-1.5 text-sm text-ink-soft hover:bg-accent-tint disabled:opacity-50"
                >
                  Cancel
                </Dialog.Close>
                <button
                  type="submit"
                  disabled={!canOpen}
                  className="milled shrink-0 rounded-md bg-accent px-4 py-1.5 text-sm font-medium text-on-accent hover:bg-accent-hover disabled:opacity-50"
                >
                  {plan.isPending ? 'Reading the item…' : start ? `${start.label} in ${name} ↗` : `Open in ${name} ↗`}
                </button>
              </div>
            )}
          </form>
          )}
        </Dialog.Content>
      </Dialog.Portal>
    </Dialog.Root>
  );
}

// Also the default export, for the lazy `import()` the list loads this behind.
export default SendToClaudeWindow;
