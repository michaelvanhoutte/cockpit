import { Fragment, useEffect, useLayoutEffect, useRef, useState, useSyncExternalStore } from 'react';
import {
  ASSISTANT_FILE_TYPES,
  ASSISTANT_MESSAGE_LIMIT,
  assistantFileAddress,
  filesRefusal,
  isContinuation,
  kindOfFile,
  type AssistantFailure,
  type AssistantKeptItem,
  type AssistantPart,
  type AssistantWhere,
} from '@cockpit/shared/assistant';
import { useIsOffline } from '../offline';
import { COARSE_POINTER } from '../selection';
import { formatFileSize, takesFiles } from '../attachmentQueue';
import { Chat, answersAgainFrom, holdsAskedItems, type Acting, type Sent, type ShownReply } from './chat';
import { Column, Trouble } from './Column';
import type { AssistantProps } from './AssistantHere';
import { Chart, ItemCards } from './Cards';
import { ChangeCard, ChangeLine, ListCard, type ListAnswer } from './Changes';
import { Words } from './Words';

type Place = Omit<AssistantWhere, 'today' | 'timeZone'>;

/** What was typed and not sent, so closing the column does not lose it. In this tab only, and only for who typed it. */
let draft: { userId: string; text: string; files: readonly File[] } = { userId: '', text: '', files: [] };

/** How near the end, in pixels, still counts as reading the end, which new words then keep in view. */
const NEAR = 60;

/**
 * The chat ("Assistant: Claude's own app can't see where you are in Cockpit:
 * ask from a chat beside the Dashboard and get an answer about your Items",
 * issue 2406). What it holds and follows is `chat.ts`.
 */
export function Assistant({
  userId,
  userName,
  justOpened,
  wide,
  onClose,
  where,
  now,
  signedOut,
  acting,
}: AssistantProps & { where: Place; now: () => Pick<AssistantWhere, 'today' | 'timeZone'>; signedOut: () => void; acting?: Acting }) {
  const [chat] = useState(() => new Chat(signedOut, acting));
  const shown = useSyncExternalStore(chat.subscribe, chat.shown);
  const offline = useIsOffline();
  const [text, setText] = useState(() => (draft.userId === userId ? draft.text : ''));
  const [files, setFiles] = useState<readonly File[]>(() => (draft.userId === userId ? draft.files : []));
  /** Why the files last pasted, dropped or picked were not added. */
  const [refusal, setRefusal] = useState<string | null>(null);
  const [filesOver, setFilesOver] = useState(false);
  const [gettingBack, setGettingBack] = useState(false);
  const box = useRef<HTMLTextAreaElement>(null);
  const picker = useRef<HTMLInputElement>(null);
  const log = useRef<HTMLDivElement>(null);
  /** Whether the end of the conversation is in view, so it stays in view as words arrive. */
  const atTheEnd = useRef(true);
  /** The first reply and the height as last drawn, so what is being read stays where it is when earlier replies are added above. */
  const drawn = useRef<{ first: string | undefined; height: number }>({ first: undefined, height: 0 });

  useEffect(() => {
    if (!offline) void chat.read();
    return () => chat.close();
  }, [chat, offline]);
  useEffect(() => {
    // A tab left in the background has not heard what other tabs did since.
    const back = () => {
      if (document.visibilityState === 'visible' && !offline) void chat.catchUp();
    };
    document.addEventListener('visibilitychange', back);
    window.addEventListener('focus', back);
    return () => {
      document.removeEventListener('visibilitychange', back);
      window.removeEventListener('focus', back);
    };
  }, [chat, offline]);
  useEffect(() => {
    if (justOpened && !window.matchMedia?.(COARSE_POINTER).matches) box.current?.focus();
    // Once, as it opens.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);
  useEffect(() => {
    draft = { userId, text, files };
  }, [userId, text, files]);
  useLayoutEffect(() => {
    const area = log.current;
    if (!area) return;
    if (shown.replies.findIndex((reply) => reply.id === drawn.current.first) > 0) area.scrollTop += area.scrollHeight - drawn.current.height;
    else if (atTheEnd.current) area.scrollTop = area.scrollHeight;
    drawn.current = { first: shown.replies[0]?.id, height: area.scrollHeight };
  }, [shown]);

  const scrolled = () => {
    const area = log.current!;
    atTheEnd.current = area.scrollHeight - area.scrollTop - area.clientHeight < NEAR;
    if (area.scrollTop < NEAR && shown.earlier) void chat.readEarlier();
  };

  const running = shown.replies.some((reply) => reply.status === 'running');
  const cannotSend = offline || running || shown.standing !== 'read';
  /** Puts words and files that were not taken back in the box, before anything put there since. */
  const backInTheBox =
    (words: string, sentFiles: readonly File[] = []) =>
    (sent: Sent) => {
      if (sent === 'taken') return;
      if (words) setText((was) => (was ? `${words}\n${was}` : words));
      if (sentFiles.length > 0) setFiles((was) => [...sentFiles, ...was]);
    };
  const send = (words: string, sentFiles: readonly File[] = []) => {
    if (cannotSend || (words.trim() === '' && sentFiles.length === 0)) return false;
    atTheEnd.current = true;
    void chat.send(words, { ...where, ...now() }, sentFiles).then(backInTheBox(words, sentFiles));
    return true;
  };
  const sendWhatIsTyped = () => {
    if (!send(text, files)) return;
    setText('');
    setFiles([]);
    setRefusal(null);
  };
  /** Adds files pasted, dropped or picked, or says why they cannot go, naming the file, and adds none of them. */
  const addFiles = async (added: readonly File[]) => {
    const checked = await filesAdded(files, added);
    setRefusal('refused' in checked ? checked.refused : null);
    if ('files' in checked) setFiles((was) => [...was, ...checked.files]);
  };

  return (
    <Column
      wide={wide}
      onNew={() => {
        atTheEnd.current = true;
        void chat.startAgain();
      }}
      onClose={onClose}
    >
      <div
        ref={log}
        role="log"
        aria-label="Conversation"
        aria-busy={running}
        onScroll={scrolled}
        className="min-h-0 flex-1 space-y-4 overflow-y-auto overscroll-contain [overflow-anchor:none] px-4 py-4 text-sm text-ink"
      >
        {shown.standing === 'failed' && !offline && <Trouble onAgain={() => void chat.read()}>The conversation could not be read.</Trouble>}
        {shown.standing === 'read' && shown.replies.length === 0 && (
          <p className="text-base font-medium text-ink-strong">What can I do for you{userName ? `, ${userName.split(' ')[0]}` : ''}?</p>
        )}
        {shown.replies.map((reply) => (
          <Fragment key={reply.id}>
            {reply.position === shown.remembersFrom && (
              <p className="flex items-center gap-2 text-xs text-ink-faint before:h-px before:flex-1 before:bg-shade/10 after:h-px after:flex-1 after:bg-shade/10">
                Claude remembers from here
              </p>
            )}
            <Reply
              reply={reply}
              refused={shown.refused}
              onAgain={
                offline || running || gettingBack
                  ? undefined
                  : !reply.trouble && (reply.status === 'interrupted' || (reply.status === 'failed' && isContinuation(reply.id)))
                    ? // Goes on from the saved words, and only from the last reply.
                      reply.id === shown.replies.at(-1)?.id
                      ? () => void chat.continue(reply, { ...where, ...now() })
                      : undefined
                    : reply.trouble
                      ? () => void chat.again(reply, { ...where, ...now() }).then(backInTheBox(reply.asked, reply.attached))
                      : () => {
                          // A second press while the files come back would send the message twice.
                          setGettingBack(true);
                          void filesBack(reply)
                            .then((back) => send(reply.asked, back))
                            .finally(() => setGettingBack(false));
                        }
              }
              onAnswer={reply.status === 'waiting' && !offline && !running ? (yes) => void chat.answer(reply, yes) : undefined}
              onList={
                // A list stopped halfway can be added again, but only while it is the last reply: a message sent since declines it.
                (reply.status === 'waiting' || (holdsAskedItems(reply) && reply.id === shown.replies.at(-1)?.id)) && !offline && !running
                  ? { add: (items) => void chat.answer(reply, true, items), cancel: () => void chat.answer(reply, false) }
                  : undefined
              }
            />
          </Fragment>
        ))}
      </div>

      <div className="shrink-0 space-y-2 px-3 pb-3">
        {shown.standing === 'read' && shown.replies.length === 0 && !offline && (
          <div className="flex flex-wrap gap-1.5">
            {suggestionsFor(where).map(({ label, asks }) => (
              <button
                key={label}
                type="button"
                onClick={() => send(asks)}
                className="rounded-full border border-shade/15 px-3 py-1 text-xs text-ink-soft hover:bg-shade/5"
              >
                {label}
              </button>
            ))}
          </div>
        )}
        {offline && <Trouble>You are offline. The assistant needs a connection.</Trouble>}
        {shown.notice && <Trouble>{shown.notice}</Trouble>}
        {refusal && <Trouble>{refusal}</Trouble>}
        <form
          aria-label="Message"
          className={`rounded-2xl border bg-card p-1.5 focus-within:border-accent ${filesOver ? 'border-accent ring-2 ring-accent' : 'border-shade/15'}`}
          onSubmit={(event) => {
            event.preventDefault();
            sendWhatIsTyped();
          }}
          onDragOver={(event) => {
            if (!takesFiles(event)) return;
            event.preventDefault();
            setFilesOver(true);
          }}
          onDragLeave={() => setFilesOver(false)}
          onDrop={(event) => {
            setFilesOver(false);
            if (event.dataTransfer.files.length === 0) return;
            event.preventDefault();
            void addFiles(Array.from(event.dataTransfer.files));
          }}
          onPaste={(event) => {
            // A paste with words is left to the box: a spreadsheet's or a document's cells come with a picture of them too.
            const pasted = Array.from(event.clipboardData.files);
            if (pasted.length === 0 || event.clipboardData.getData('text/plain').trim() !== '') return;
            event.preventDefault();
            void addFiles(pasted);
          }}
        >
          {files.length > 0 && (
            <div role="group" aria-label="Files to send" className="flex flex-wrap gap-1.5 p-1 pb-1.5">
              {files.map((file, at) => (
                <div key={at} className="flex max-w-full items-center gap-2 rounded-md border border-shade/10 bg-field px-2 py-1.5 text-sm">
                  <FileThumb file={file} className="size-8" />
                  <span className="min-w-0">
                    <span className="block max-w-40 truncate font-medium text-ink">{file.name}</span>
                    <span className="block text-xs text-ink-faint">{formatFileSize(file.size)}</span>
                  </span>
                  <button
                    type="button"
                    onClick={() => setFiles((was) => was.filter((one) => one !== file))}
                    title="Remove"
                    aria-label={`Remove ${file.name}`}
                    className="shrink-0 rounded-md border border-shade/10 px-2 text-sm text-ink-faint hover:border-accent hover:bg-accent-tint hover:text-ink"
                  >
                    ✕
                  </button>
                </div>
              ))}
            </div>
          )}
          <div className="flex items-end gap-1.5">
            <button
              type="button"
              aria-label="Attach a picture or a PDF"
              title="Attach a picture or a PDF"
              onClick={() => picker.current?.click()}
              className="inline-flex size-8 shrink-0 items-center justify-center rounded-full text-ink-soft hover:bg-shade/5 hover:text-ink"
            >
              <svg aria-hidden="true" viewBox="0 0 16 16" className="size-4 fill-none stroke-current" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round">
                <path d="M13.5 7.5 8.1 12.9a3.3 3.3 0 0 1-4.7-4.7L9 2.6a2.2 2.2 0 0 1 3.1 3.1L6.6 11.2a1.1 1.1 0 0 1-1.6-1.6l5-5" />
              </svg>
            </button>
            <input
              ref={picker}
              type="file"
              multiple
              accept={ASSISTANT_FILE_TYPES.join(',')}
              aria-label="Pictures or PDFs to send"
              className="hidden"
              onChange={(event) => {
                if (event.target.files && event.target.files.length > 0) void addFiles(Array.from(event.target.files));
                event.target.value = '';
              }}
            />
            <textarea
              ref={box}
              value={text}
              maxLength={ASSISTANT_MESSAGE_LIMIT}
              rows={1}
              placeholder="Ask Cockpit…"
              aria-label="Message to the assistant"
              enterKeyHint="send"
              onChange={(event) => setText(event.target.value)}
              onKeyDown={(event) => {
                if (event.key !== 'Enter' || event.shiftKey || event.nativeEvent.isComposing) return;
                event.preventDefault();
                sendWhatIsTyped();
              }}
              className="field-sizing-content max-h-40 min-w-0 flex-1 resize-none bg-transparent py-1 text-sm text-ink outline-none placeholder:text-ink-faint max-md:text-base"
            />
            {running ? (
              <button
                type="button"
                aria-label="Stop"
                title="Stop"
                onClick={() => chat.stop()}
                className="inline-flex size-8 shrink-0 items-center justify-center rounded-full bg-accent text-on-accent hover:bg-accent-hover"
              >
                <svg aria-hidden="true" viewBox="0 0 10 10" className="size-2.5 fill-current">
                  <rect width="10" height="10" rx="1.5" />
                </svg>
              </button>
            ) : (
              <button
                type="submit"
                aria-label="Send"
                title="Send (Enter)"
                disabled={cannotSend || (text.trim() === '' && files.length === 0)}
                className="inline-flex size-8 shrink-0 items-center justify-center rounded-full bg-accent text-on-accent hover:bg-accent-hover disabled:opacity-40"
              >
                ↑
              </button>
            )}
          </div>
        </form>
        <p className="text-center text-xs text-ink-faint">It can be wrong. It asks before it deletes.</p>
      </div>
    </Column>
  );
}

/** What to ask where you are: each works with what the assistant can do now. */
function suggestionsFor(where: Place): { label: string; asks: string }[] {
  return [
    ...(where.openItemId
      ? [
          { label: 'Break it into steps', asks: 'Break the open Item into concrete steps and propose them as new Items.' },
          { label: 'Suggest a next action', asks: 'What is the best next action for the open Item? Suggest one and set it if I agree.' },
          { label: 'Find related Items', asks: 'Find Items related to the open one.' },
        ]
      : []),
    ...(where.pickedItemIds.length > 0
      ? [
          { label: 'Plan them over this week', asks: 'Spread the rows I picked over this week by setting due dates. Show me the plan first.' },
          { label: 'Summarise the picked rows', asks: 'Summarise the rows I picked.' },
        ]
      : []),
    ...(!where.openItemId && where.pickedItemIds.length === 0
      ? [
          { label: 'Sort out my Inbox', asks: 'Go through my Inbox here and propose where each Item goes.' },
          { label: 'What needs me today?', asks: 'What needs my attention today? Look across all my Workspaces.' },
          ...(where.dashboard ? [{ label: 'Chart this Workspace', asks: 'Chart how many open Items each Panel on this Dashboard holds.' }] : []),
          { label: 'Turn text into Items', asks: 'I want to paste some text and have you turn it into Items.' },
        ]
      : []),
  ];
}

function Reply({ reply, refused, onAgain, onAnswer, onList }: { reply: ShownReply; refused: readonly string[]; onAgain: (() => void) | undefined; onAnswer: ((yes: boolean) => void) | undefined; onList: ListAnswer | undefined }) {
  const last = reply.parts.at(-1);
  const { says, again, label } = troubleWith(reply);
  return (
    <article className="space-y-2">
      <SentFiles reply={reply} />
      {reply.asked !== '' && (
        <p className="ml-auto w-fit max-w-[85%] whitespace-pre-wrap rounded-2xl bg-accent-tint px-3 py-2 wrap-anywhere">{reply.asked}</p>
      )}
      {reply.parts.map((part) => (
        <Part key={part.id} part={part} running={reply.status === 'running'} unsaved={refused.includes(part.id)} onAnswer={onAnswer} onList={onList} />
      ))}
      {reply.status === 'running' && !(last?.kind === 'lookup' && last.state === 'running') && (
        <p className="text-xs text-ink-faint">
          <span aria-hidden="true" className="motion-safe:animate-pulse">
            ●
          </span>
          <span className="sr-only">Answering…</span>
        </p>
      )}
      {says && (
        <Trouble onAgain={again ? onAgain : undefined} label={label}>
          {says}
        </Trouble>
      )}
    </article>
  );
}

/**
 * Why files cannot be added to the message, naming the file, or null where they
 * can (issue 2411): each is what its first bytes say, whatever it is called, and
 * they fit with those already there. A picture's sides are left to the Worker,
 * which reads more of it.
 */
async function filesAdded(there: readonly File[], added: readonly File[]): Promise<{ files: File[] } | { refused: string }> {
  const files: File[] = [];
  for (const file of added) {
    const type = kindOfFile(new Uint8Array(await file.slice(0, 1024).arrayBuffer()));
    if (type === null) return { refused: `“${file.name}” is not a picture or a PDF, so it can't be sent.` };
    // Kept as the type its bytes say, which is what it is shown and counted as.
    files.push(file.type === type ? file : new File([file], file.name, { type, lastModified: file.lastModified }));
  }
  const refused = filesRefusal([...there, ...files].map(({ name, type, size }) => ({ name, type, size })));
  return refused ? { refused } : { files };
}

/**
 * The files a message was sent with, to send it again: this tab's own copies, or
 * after a reload those Cockpit still keeps, fetched back. One no longer kept is
 * left out.
 */
async function filesBack(reply: ShownReply): Promise<readonly File[]> {
  if (reply.attached) return reply.attached;
  const fetched = await Promise.all(
    (reply.files ?? []).map(async (file, n) => {
      const res = await fetch(assistantFileAddress(reply.id, n)).catch(() => null);
      return res?.ok ? new File([await res.blob()], file.name, { type: file.type }) : null;
    }),
  );
  return fetched.filter((file) => file !== null);
}

/** A file as a small picture, or a page for a PDF: from this tab's copy where it has one, else from Cockpit behind the sign-in. */
function FileThumb({ file, address, type, className }: { file?: File | undefined; address?: string | undefined; type?: string; className: string }) {
  const [url, setUrl] = useState<string | null>(null);
  useEffect(() => {
    if (!file) return;
    const made = URL.createObjectURL(file);
    setUrl(made);
    return () => URL.revokeObjectURL(made);
  }, [file]);
  const picture = (file?.type ?? type ?? '').startsWith('image/');
  const src = file ? url : address;
  return picture && src ? (
    <img src={src} alt="" className={`shrink-0 rounded object-cover ${className}`} />
  ) : (
    <span aria-hidden="true" className={`inline-flex shrink-0 items-center justify-center text-lg ${className}`}>
      📄
    </span>
  );
}

/** The files a message was sent with, above its words: a picture as a thumbnail, a PDF by its name, each opening in a tab of its own. */
function SentFiles({ reply }: { reply: ShownReply }) {
  const files = reply.files ?? reply.attached?.map((file) => ({ name: file.name, type: file.type, size: file.size })) ?? [];
  if (files.length === 0) return null;
  return (
    <ul aria-label="Files sent" className="ml-auto flex w-fit max-w-[85%] flex-wrap justify-end gap-1.5">
      {files.map((file, n) => {
        const own = reply.attached?.[n];
        const address = reply.files ? assistantFileAddress(reply.id, n) : undefined;
        const shown = file.type.startsWith('image/') ? (
          <FileThumb file={own} address={address} type={file.type} className="h-20 max-w-40" />
        ) : (
          <span className="flex items-center gap-1.5 rounded-md border border-shade/10 bg-field px-2 py-1.5">
            <FileThumb file={own} address={address} type={file.type} className="size-5" />
            <span className="max-w-40 truncate">{file.name}</span>
          </span>
        );
        return (
          <li key={n} title={file.name}>
            {address ? (
              <a href={address} target="_blank" rel="noreferrer" aria-label={`Open ${file.name}`} className="block">
                {shown}
              </a>
            ) : (
              shown
            )}
          </li>
        );
      })}
    </ul>
  );
}

/** What each of the assistant's tools is doing, what it did, and what it could not do. A tool this version does not know is a lookup. */
const TOOL_WORDS: Record<string, [string, string, string]> = {
  go_to: ['Going there', 'Went there', "Couldn't go there"],
  open_item: ['Opening it', 'Opened it', "Couldn't open it"],
  show_on_dashboard: ['Finding it on the Dashboard', 'Showed it on the Dashboard', "Couldn't show it on the Dashboard"],
  filter_dashboard: ['Filtering the Dashboard', 'Changed the Dashboard’s filter', "Couldn't filter the Dashboard"],
  pick_items: ['Picking rows', 'Picked rows', "Couldn't pick rows"],
  show_items: ['Showing Items', 'Showed Items', "Couldn't show the Items"],
  show_chart: ['Drawing a chart', 'Drew a chart', "Couldn't draw the chart"],
  review_new_items: ['Drafting Items', 'Drafted Items', "Couldn't draft the Items"],
  read_structure: ['Looking at how Cockpit is set up', 'Looked at how Cockpit is set up', "Couldn't look at how Cockpit is set up"],
  read_whiteboard: ['Looking at the whiteboard', 'Looked at the whiteboard', "Couldn't look at the whiteboard"],
};
/** What a move says when this tab did not make it because the Item form holds changes that are not saved. */
const NOT_MADE: Record<string, string> = {
  go_to: 'Not gone there',
  open_item: 'Not opened',
  show_on_dashboard: 'Not shown on the Dashboard',
  filter_dashboard: 'Not filtered',
  pick_items: 'Not picked',
};
const LOOKING: [string, string, string] = ['Looking through your Items', 'Looked through your Items', "Couldn't look through your Items"];

function Part({ part, running, unsaved, onAnswer, onList }: { part: AssistantPart; running: boolean; unsaved: boolean; onAnswer: ((yes: boolean) => void) | undefined; onList: ListAnswer | undefined }) {
  if (part.kind === 'words') return <Words text={part.text} />;
  if (part.kind === 'items') return <ItemCards title={part.title} ids={part.ids} />;
  if (part.kind === 'chart') return <Chart title={part.title} unit={part.unit} data={part.data} />;
  if (part.kind === 'change') return <ChangeLine change={part} />;
  if (part.kind === 'card') return <ChangeCard card={part} onAnswer={onAnswer} />;
  if (part.kind === 'list') return <ListCard list={part} answer={onList} adding={running} />;
  const looking = part.state === 'running' && running;
  const [doing, did, couldNot] = TOOL_WORDS[part.tool] ?? LOOKING;
  const notMade = unsaved && part.state === 'done' ? NOT_MADE[part.tool] : undefined;
  if (notMade) {
    return (
      <p className="text-xs text-ink-faint">
        <span aria-hidden="true">✕</span> {notMade}: you have unsaved changes
      </p>
    );
  }
  return (
    <p className="text-xs text-ink-faint">
      <span aria-hidden="true">{looking ? '●' : part.state === 'done' ? '✓' : '✕'}</span> {looking ? `${doing}…` : part.state === 'done' ? did : couldNot}
    </p>
  );
}

/** Why a reply ended without its answer, in plain words, and whether asking again can help. */
function troubleWith(reply: ShownReply): { says: string | null; again: boolean; label?: string } {
  if (reply.trouble === 'unsent') return { says: "The assistant can't be reached. Your message was not sent.", again: true };
  if (reply.trouble === 'lost') return { says: 'The connection was lost while this was being written.', again: true };
  if (reply.status === 'interrupted') return { says: 'Interrupted.', again: true, label: 'Continue' };
  if (reply.status === 'stopped') return { says: 'Stopped.', again: false };
  if (reply.status !== 'failed') return { says: null, again: false };
  const why = WHY[reply.reason ?? 'error'](reply);
  // Asking the same again could make its changes twice, an Item added among them.
  return madeChanges(reply) ? { ...why, again: false } : why;
}

/** Whether any change of the reply was, or may have been, made: a refused one that lists fields went partway. */
const madeChanges = (reply: ShownReply): boolean =>
  reply.parts.some((part) => (part.kind === 'card' ? part.changes : part.kind === 'list' ? part.items : part.kind === 'change' ? [part] : []).some(({ state, fields }) => state === 'done' || state === 'making' || state === 'unknown' || (state === 'refused' && fields.length > 0)));

const WHY: Record<AssistantFailure, (reply: ShownReply) => { says: string; again: boolean }> = {
  unreachable: () => ({ says: "Claude can't be reached.", again: true }),
  'no-key': () => ({ says: "Claude can't be reached: this Cockpit has no key for it.", again: true }),
  spent: (reply) => ({ says: `The assistant is done for today. It answers again from ${answersAgainFrom(reply.settledAt ?? reply.startedAt)}.`, again: false }),
  'too-long-to-read': () => ({ says: 'This file is too long to read in a day.', again: false }),
  'too-long': () => ({ says: 'The answer got too long and stops here.', again: false }),
  declined: () => ({ says: 'Claude declined to answer this.', again: false }),
  error: () => ({ says: 'Something went wrong in Cockpit.', again: true }),
};
