import { Fragment, useEffect, useLayoutEffect, useRef, useState, useSyncExternalStore } from 'react';
import {
  ASSISTANT_MESSAGE_LIMIT,
  isContinuation,
  type AssistantFailure,
  type AssistantKeptItem,
  type AssistantPart,
  type AssistantWhere,
} from '@cockpit/shared/assistant';
import { useIsOffline } from '../offline';
import { COARSE_POINTER } from '../selection';
import { Chat, answersAgainFrom, holdsAskedItems, type Acting, type ShownReply } from './chat';
import { Column, Trouble } from './Column';
import type { AssistantProps } from './AssistantHere';
import { Chart, ItemCards } from './Cards';
import { ChangeCard, ChangeLine, ListCard, type ListAnswer } from './Changes';
import { Words } from './Words';

type Place = Omit<AssistantWhere, 'today' | 'timeZone'>;

/** What was typed and not sent, so closing the column does not lose it. In this tab only, and only for who typed it. */
let draft = { userId: '', text: '' };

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
  const box = useRef<HTMLTextAreaElement>(null);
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
    draft = { userId, text };
  }, [userId, text]);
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
  /** Puts words that were not taken back in the box, above anything typed there since. */
  const backInTheBox = (words: string) => (sent: 'taken' | 'busy') => {
    if (sent === 'busy') setText((was) => (was ? `${words}\n${was}` : words));
  };
  const send = (words: string) => {
    if (cannotSend || words.trim() === '') return false;
    atTheEnd.current = true;
    void chat.send(words, { ...where, ...now() }).then(backInTheBox(words));
    return true;
  };
  const sendWhatIsTyped = () => {
    if (send(text)) setText('');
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
              onAgain={
                offline || running
                  ? undefined
                  : !reply.trouble && (reply.status === 'interrupted' || (reply.status === 'failed' && isContinuation(reply.id)))
                    ? // Goes on from the saved words, and only from the last reply.
                      reply.id === shown.replies.at(-1)?.id
                      ? () => void chat.continue(reply, { ...where, ...now() })
                      : undefined
                    : reply.trouble
                      ? () => void chat.again(reply, { ...where, ...now() }).then(backInTheBox(reply.asked))
                      : () => void send(reply.asked)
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
        <form
          className="flex items-end gap-2 rounded-2xl border border-shade/15 bg-card p-1.5 pl-3 focus-within:border-accent"
          onSubmit={(event) => {
            event.preventDefault();
            sendWhatIsTyped();
          }}
        >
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
              disabled={cannotSend || text.trim() === ''}
              className="inline-flex size-8 shrink-0 items-center justify-center rounded-full bg-accent text-on-accent hover:bg-accent-hover disabled:opacity-40"
            >
              ↑
            </button>
          )}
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

function Reply({ reply, onAgain, onAnswer, onList }: { reply: ShownReply; onAgain: (() => void) | undefined; onAnswer: ((yes: boolean) => void) | undefined; onList: ListAnswer | undefined }) {
  const last = reply.parts.at(-1);
  const { says, again, label } = troubleWith(reply);
  return (
    <article className="space-y-2">
      {reply.asked !== '' && (
        <p className="ml-auto w-fit max-w-[85%] whitespace-pre-wrap rounded-2xl bg-accent-tint px-3 py-2 wrap-anywhere">{reply.asked}</p>
      )}
      {reply.parts.map((part) => (
        <Part key={part.id} part={part} running={reply.status === 'running'} onAnswer={onAnswer} onList={onList} />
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
};
const LOOKING: [string, string, string] = ['Looking through your Items', 'Looked through your Items', "Couldn't look through your Items"];

function Part({ part, running, onAnswer, onList }: { part: AssistantPart; running: boolean; onAnswer: ((yes: boolean) => void) | undefined; onList: ListAnswer | undefined }) {
  if (part.kind === 'words') return <Words text={part.text} />;
  if (part.kind === 'items') return <ItemCards title={part.title} ids={part.ids} />;
  if (part.kind === 'chart') return <Chart title={part.title} unit={part.unit} data={part.data} />;
  if (part.kind === 'change') return <ChangeLine change={part} />;
  if (part.kind === 'card') return <ChangeCard card={part} onAnswer={onAnswer} />;
  if (part.kind === 'list') return <ListCard list={part} answer={onList} adding={running} />;
  const looking = part.state === 'running' && running;
  const [doing, did, couldNot] = TOOL_WORDS[part.tool] ?? LOOKING;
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
  'too-long': () => ({ says: 'The answer got too long and stops here.', again: false }),
  declined: () => ({ says: 'Claude declined to answer this.', again: false }),
  error: () => ({ says: 'Something went wrong in Cockpit.', again: true }),
};
