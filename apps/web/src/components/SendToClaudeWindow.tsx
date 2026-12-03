import { useEffect, useRef, useState } from 'react';
import * as Dialog from '@radix-ui/react-dialog';
import { useQuery } from '@tanstack/react-query';
import {
  CLAUDE_DESTINATIONS,
  MAX_CLAUDE_LINK_LENGTH,
  CLAUDE_DESTINATION_NAMES,
  claudeLinkFor,
  promptFor,
  sendPlanSchema,
  uuidv7,
  type Attachment,
  type ClaudeDestination,
  type Item,
  type ProposedFrom,
} from '@cockpit/shared';
import { CommandRefused, api, refusal } from '../api/client';
import { useSendCommand } from '../api/queries';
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
 * **An Item someone else sent says so at the head of the prompt**
 * (`promptFor`): its words are theirs.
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
  // One Run id for this window: the prompt names it, and an Open pressed
  // twice is the same Run, not two.
  const [runId] = useState(() => uuidv7());
  // Code unless the person says Cowork, as the approved window opens (issue 2109, "POC B source: the send window").
  const [destination, setDestination] = useState<ClaudeDestination>('code');
  const [folder, setFolder] = useState(lastFolder);
  const [edited, setEdited] = useState<string | null>(null);
  const [sending, setSending] = useState(false);
  const [failed, setFailed] = useState<string | null>(null);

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
  const prompt =
    edited ?? promptFor({ words: plan.data?.restated ?? null, title: item.title, description: item.description, attachments: linked, runId, from });

  const name = CLAUDE_DESTINATION_NAMES[destination];
  const link = claudeLinkFor(destination, prompt.trim(), folder);
  const tooLong = link.length > MAX_CLAUDE_LINK_LENGTH;
  const canOpen = ready && !sending && prompt.trim().length > 0 && !tooLong;
  // An app allowed only to read your Panels cannot report on a Run, so it is no app to follow the work.
  const noAppConnected = apps.data !== undefined && !apps.data.apps.some((app) => app.kind === 'captures');

  const open = async () => {
    if (!canOpen) return;
    setSending(true);
    setFailed(null);
    const chosen = folder.trim();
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
        },
      });
    } catch (failure) {
      setFailed(failure instanceof CommandRefused ? failure.message : 'That did not reach the server. Try again.');
      setSending(false);
      return;
    }
    rememberFolder(chosen);
    openClaude(claudeLinkFor(destination, prompt.trim(), chosen));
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
          className="fixed z-floating left-1/2 top-1/2 flex h-[min(44rem,calc(100vh-2rem))] w-[min(40rem,calc(100vw-2rem))] -translate-x-1/2 -translate-y-1/2 flex-col overflow-y-auto rounded-lg border border-shade/10 bg-surface p-5 shadow-lg"
        >
          <Dialog.Title className="truncate text-base font-semibold">Send “{item.title}” to Claude</Dialog.Title>

          <form
            onSubmit={(event) => {
              event.preventDefault();
              void open();
            }}
            className="flex min-h-0 flex-1 flex-col"
          >
            <div className="mt-4 flex items-center gap-3">
              <div role="radiogroup" aria-label="Send to" className="inline-flex rounded-md border border-shade/10 p-0.5">
                {CLAUDE_DESTINATIONS.map((one) => (
                  <button
                    key={one}
                    type="button"
                    role="radio"
                    aria-checked={destination === one}
                    disabled={sending}
                    onClick={() => setDestination(one)}
                    className={`rounded px-3 py-1 text-sm ${destination === one ? 'bg-accent text-on-accent' : 'text-ink-soft hover:bg-accent-tint'}`}
                  >
                    {CLAUDE_DESTINATION_NAMES[one]}
                  </button>
                ))}
              </div>
            </div>

            <label className="mt-3 block text-sm text-ink-soft">
              Folder
              <input
                value={folder}
                disabled={sending}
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
                disabled={sending || !ready}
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
                {plan.isPending ? 'Reading the item…' : `Open in ${name} ↗`}
              </button>
            </div>
          </form>
        </Dialog.Content>
      </Dialog.Portal>
    </Dialog.Root>
  );
}

// Also the default export, for the lazy `import()` the list loads this behind.
export default SendToClaudeWindow;
