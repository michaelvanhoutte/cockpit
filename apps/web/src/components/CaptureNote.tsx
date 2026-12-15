import { Suspense, lazy, useEffect, useRef, useState } from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import {
  itemLabel,
  plainWords,
  titleFromFileName,
  uuidv7,
  type Priority,
  type Workspace,
  type WorkspaceSnapshot,
  filingsThatFile,
  additionsOf,
  type DictationLanguage,
  type Mailbox,
} from '@cockpit/shared';
import { FileOnLine, type FiledOn } from './FileOnLine';
import { filedOnOf, parentOf, type CaptureOpening } from '../captureOpener';
import { unfoldAll } from '../unfoldedParents';
import { useUndo } from '../undo';
import { useFilingConflict } from '../filingConflict';
import { announce, offerCapture, takeKeptCapture } from '../keptCapture';
import { tabMemory } from '../updating';
import { CommandRefused, uploadAttachment } from '../api/client';
import { snapshotQuery, useSendCommand, whyNotDone } from '../api/queries';
import { useWorkspaces } from '../api/useWorkspaces';
import { addedLabel } from '../dateFormat';
import { useDrawnSelect } from '../api/useSnapshot';
import { checkAttachmentFiles, formatFileSize, takesFiles } from '../attachmentQueue';
import { browserStore, workspaceToCaptureFrom } from '../lastVisited';
import { useCapture } from '../capture';
import { languageOfRecording, sentOf, stateOf, whatGoesBack, type KeptEmail, type OutboxEntry } from '../captureOutbox';
import { fileOf, useOutbox, type KeepingStep, useWaitingCaptures } from '../captureOutboxSender';
import { useHeldCopy, useWorkspaceHolding } from '../api/useWorkspaceHolding';
import { useDockedItem, useOpenItem } from '../itemForm';
import { possibleDuplicatesOf, whenCaptured } from '../duplicates';
import type { Arrived } from '../shares';
import { LazyRichDescription, NewerVersionIfStale, WhateverTheEditorDoes } from '../description/lazyEditor';
import { DueChips, LIT_BUTTON, PriorityFlags, QUIET_BUTTON, STRIP_BUTTON } from './StripChoices';
import { appendPhrase } from '../dictation';
import { DictationLanguageTag } from './DictationLanguageTag';
import { useDictationLanguage, type DictationLanguageChoice } from '../dictationLanguage';
import { clock, useRecordedDictation, type RecordedDictation, type StartRecording } from '../recording';
import { browserWakeLock, useScreenWakeLock, type WakeLockApi } from '../wakeLock';
import { transcriptionOfferedQuery } from '../api/transcription';
import { useKeptRecordings } from '../keptRecordings';
import { useIsOffline } from '../offline';
import { mostUsedPanelsQuery } from '../api/mostUsedPanels';
import { panelsToOffer } from '../mostUsedPanels';
import { sentEmailsAvailable } from '../api/sentEmails';
import type { EmailEntry } from '@cockpit/shared/sent-emails';
import { emailFromItem, lastMailboxIn } from '../emailDraft';
import { aTab } from '../draftAsk';

/** *Follow an email…* is a chunk of its own, fetched when its entry is first pressed ("Mail follow-up: an email picked in Capture makes a second Item", issue 2075). */
const FollowEmail = lazy(() => import('./FollowEmail').then((one) => ({ default: one.FollowEmail })));

/** The title an empty note gets on Capture's *Write…* until the email is sent, when its subject replaces it. */
export const NEW_EMAIL_TITLE = 'New email';

/** What Capture keeps of an email picked in the list. */
const keptOf = (email: EmailEntry): KeptEmail => ({
  sourceAccountId: email.sourceAccountId,
  conversationId: email.conversationId,
  link: email.link,
  byYou: email.byYou,
  person: email.to,
  at: email.sentAt,
  excerpt: email.excerpt,
  subject: email.subject,
  // Handed on with the capture for the Item's filing suggestion (issue 2169).
  ...(email.addresses && email.addresses.length > 0 ? { addresses: email.addresses } : {}),
});

/**
 * How long Capture waits for the outbox to keep a note before it says so. A write
 * that never finishes - the browser's storage hanging - used to leave the press
 * looking like nothing happened and every later press returning silently.
 */
export const KEEP_BOUND_MS = 8000;

const WHERE_STUCK: Record<KeepingStep, string> = {
  files: ' (stuck reading its files)',
  store: ' (stuck storing it)',
};

/** Said under the strip when a write outlasts the bound, naming the step it is stuck at; the note is still in the box. */
export const notKeptInTime = (step?: KeepingStep) =>
  `That note did not get kept on this device in time${step ? WHERE_STUCK[step] : ''}. It is still in the box - press Capture to try again.`;

/** Said where that recording could not be kept under the strip, so it stays listed to put back again. */
export const RECORDING_NOT_PUT_BACK = 'The recording could not be kept here to retry, so it stays listed.';

/**
 * The Capture form itself: the note, where it goes as one
 * more row of chips, and under the Capture button one line saying what was
 * captured, with Undo ("Capture Page", artboards 2a and 2c; issue 1104).
 *
 * **One form in two places** ("Capture over the screen you are on, and open it
 * with C", issue 536): the page a phone and a typed `/capture` open
 * (pages/CapturePage.tsx), and the window the header's Capture tab and `C` open
 * over the screen at a desk (components/CaptureWindow.tsx). Both are the same
 * thing to capture with, so both draw this.
 *
 * **Capturing never waits on the network** ("Keep a capture made offline, and
 * send it once a connection gets through", issue 610): Capture writes the note
 * and its files to the outbox (`captureOutboxSender.tsx`), the box empties once
 * that write is done, and the outbox sends it. What is still waiting or refused
 * is one line drawn from the outbox, so it survives a reload. Only where the outbox
 * cannot be written - a private window, storage refused - does Capture send
 * directly, through `useCapture`, and refuse offline as it always did.
 *
 * **Where starts on `startsIn`**, the workspace you are in, or on *Any
 * workspace* where Capture was reached from outside one. A different choice
 * holds for as long as this is mounted: the window unmounts it on closing, so
 * reopening starts on the current workspace again.
 */
export function CaptureNote({
  startsIn,
  startsOn,
  arrived,
  onPutOn,
  onCaptured,
  onKept,
  onOpenedItem,
  dictating,
  wakeLock = browserWakeLock,
  shownAs = 'page',
}: {
  startsIn: string | null;
  /** Whether this is the Capture page or the desk window over a screen, which an update's reload reopens as it was. */
  shownAs?: 'page' | 'window' | undefined;
  /**
   * What a Panel's + or a row's *Add a child item…* opens: a Panel *File on* starts holding, and so its Workspace for
   * Where (issue 1105), or the Item the note goes inside as a chip *Child of <parent>* and *File on* empty; a heading's
   * + also brings the category, as a chip, and the status of its column (issue 2088).
   */
  startsOn?: CaptureOpening | FiledOn | null | undefined;
  /** What the share sheet handed over, claimed by the page: put on the note once, as if typed and dropped here. */
  arrived?: Arrived | null | undefined;
  /** Said once `arrived` is on the note, so the page can stop offering it to a form drawn again. */
  onPutOn?: (() => void) | undefined;
  /** Said when a capture is made on this form. */
  onCaptured?: (() => void) | undefined;
  /**
   * Said once a capture made on this form is kept: written to the outbox on this
   * device, or, where the outbox cannot be written, kept by the server with every
   * file attached. Not when Capture is pressed (`onCaptured`), since a note that
   * was not kept stays in the box and whoever closes this on hearing it would
   * take the note with it.
   */
  onKept?: (() => void) | undefined;
  /** Said when a line here opens an Item's form, so the window it is in can close. */
  onOpenedItem?: (() => void) | undefined;
  /**
   * What dictation records with and transcribes with: the browser's recorder and
   * the Worker, unless a test hands in fakes. `transcriber` says whether the
   * Worker can transcribe; left out, the page asks `/health`.
   */
  dictating?:
    | {
        record?: StartRecording | null;
        transcribe?: (recording: Blob, language?: DictationLanguage) => Promise<string>;
        transcriber?: boolean;
        limitSeconds?: number;
        /** Where the EN/NL choice is kept: this browser's storage, unless a test hands in its own. */
        store?: Storage | undefined;
      }
    | undefined;
  /** The browser's wake lock, or a fake. */
  wakeLock?: (() => WakeLockApi | undefined) | undefined;
}) {
  const { data: list } = useWorkspaces();
  const workspaces = list?.workspaces ?? [];
  /**
   * The workspace this is captured *from*, which every Item records even while
   * it belongs to none ("Capture something before you know which workspace it
   * belongs to", issue 165). The page has no workspace of its own, so the
   * honest answer is the one you were last in (`lastVisited.ts`).
   *
   * **Worked out on every render, against the list as it stands.** The route
   * asks the same question to know which snapshot to wait for, and that is a
   * different question: it is answered once, at load. This one has to keep
   * being answered, because the workspace can go while you sit here - deleting
   * one that is neither the last nor the screen behind you leaves you on this
   * page on purpose (components/WorkspaceTabs.tsx), and a frozen answer
   * would then point at a workspace whose snapshot is a 404, leaving nothing to
   * capture with and no chip to say so.
   */
  const from = workspaceToCaptureFrom(browserStore(), workspaces);

  const [message, setMessage] = useState('');
  /**
   * The note as it stands this instant, for the two things that arrive between
   * renders: the words of a dictation, which land after whatever was typed while
   * they were being transcribed ("Dictate in Write with Whisper", issue 1041),
   * and Capture pressed while they are still on their way.
   */
  const noteNow = useRef(message);
  noteNow.current = message;
  const changeNote = (next: string) => {
    noteNow.current = next;
    setMessage(next);
  };
  /** Whether the Worker can transcribe at all; the mic is drawn only where it can. */
  const transcribable = useQuery({
    ...transcriptionOfferedQuery,
    enabled: dictating?.transcriber === undefined,
  });
  const keptRecordings = useKeptRecordings();
  const language = useDictationLanguage(dictating?.store);
  const dictation = useRecordedDictation({
    ...dictating,
    language: language.now,
    // A recording whose words do not come back waits on this device, with Retry
    // ("Keep a recording Write could not transcribe, with Retry", issue 1044).
    keeping: keptRecordings,
    transcriber: dictating?.transcriber ?? transcribable.data ?? false,
    onWords: (words) => changeNote(appendPhrase(noteNow.current, words)),
  });
  // The screen stays on exactly while recording: not while starting or
  // transcribing. A hidden page lets go of the lock and also ends the recording
  // (`useRecordedDictation`), so nothing is taken again on coming back.
  useScreenWakeLock(wakeLock, dictation.listening);
  const shown = message;
  /**
   * Whether the note is written in the formatted editor ("Switch the Capture
   * note to formatted", issue 758). Always plain on opening, and kept through
   * captures until the form closes: the editor is a download, and a note that
   * is usually a sentence should not pay for it.
   */
  const [formatted, setFormatted] = useState(false);
  /** The editor's file or its drawing failed: the note stays plain, and says so. */
  const [formattingFailed, setFormattingFailed] = useState(false);
  /**
   * Milkdown owns its document once it is made, so a note changed from outside
   * the editor - a dictated phrase, the box emptying after a capture, Put back -
   * is shown by building it again. `fromEditor` is the last text the editor
   * itself reported or was given, which is how its own keystrokes are told
   * apart from those.
   */
  const [generation, setGeneration] = useState(0);
  const fromEditor = useRef(shown);
  /**
   * The keyboard stays in the note across a switch, and across the editor being
   * built again, as neither is a reason to click into it again. The plain box is
   * there at once; the editor is looked for until it has been drawn.
   */
  const refocus = useRef(false);
  const theNote = () =>
    form.current?.querySelector<HTMLElement>('textarea:not([readonly]), [role="textbox"][contenteditable="true"]');
  useEffect(() => {
    if (!refocus.current) return;
    refocus.current = false;
    let tries = 0;
    const timer = setInterval(() => {
      const note = theNote();
      if (note || ++tries > 40) {
        clearInterval(timer);
        note?.focus();
      }
    }, 50);
    return () => clearInterval(timer);
  }, [formatted, generation]);
  useEffect(() => {
    // Only the editor needs building again: the plain box shows `shown` as it is.
    if (!formatted || shown === fromEditor.current) return;
    fromEditor.current = shown;
    // Building it again takes the cursor with the old one, if it was in it.
    if (form.current?.querySelector('[role="textbox"][contenteditable]')?.contains(document.activeElement)) {
      refocus.current = true;
    }
    setGeneration((was) => was + 1);
  }, [shown, formatted]);
  /** Which workspace it belongs to, or null for *Any workspace*. */
  const [where, setWhere] = useState<string | null>(startsOn?.workspaceId ?? startsIn);
  const [refused, setRefused] = useState<string | null>(null);
  /**
   * What the strip inside the box has chosen ("Set a priority and a due date
   * while capturing", issue 611): neither until pressed, and neither again once
   * a capture has been kept - unlike Where, which carries over, because
   * a deadline belongs to the one note it was set for. A refused capture puts
   * both back with the note.
   *
   * The due date is the day alone: the shortcuts are always three different
   * days, so the lit one is read off the day however it was reached.
   */
  const [priority, setPriority] = useState<Priority | null>(null);
  const [due, setDue] = useState<string | null>(null);
  /**
   * The Panels *File on* has chosen ("File a note on Panels from Capture,
   * skipping the Inbox", issue 1101). Empty is the Inbox. All of one Workspace,
   * which the first one picked settles. Like the strip, empty again once a
   * capture is kept, and put back with a refused one.
   */
  const [filed, setFiled] = useState<FiledOn[]>(() => {
    const opened = filedOnOf(startsOn);
    return opened ? [opened] : [];
  });
  /**
   * The Item the note goes inside and the category it takes, each a chip that taking off drops
   * ("Panels: a new Item can't be added straight inside another Item or under a category heading", issue 2088).
   * Like the strip, empty again once a capture is kept and put back with a refused one.
   */
  const [inside, setInside] = useState<{ id: string; name: string } | null>(parentOf(startsOn));
  const [category, setCategory] = useState<string | null>(filedOnOf(startsOn)?.category ?? null);
  /**
   * The capture just made, until the next one or the form closes: the line
   * beside the button and the draft Undo puts back. In this form's memory
   * alone, so a reload has neither (issue 1104).
   */
  const [last, setLast] = useState<Captured | null>(null);
  /**
   * **Add to this** is pressed ("Capture append: add to the Item you just
   * captured with an Add to this button", issue 1640): the next capture is a
   * note added to the Item the line names rather than an Item of its own. For
   * one capture only; pressed again for the one after, and pressed while lit to
   * take it back. Like the line, in this form's memory alone.
   */
  const [adding, setAdding] = useState(false);
  /** Undo is working on it: pressed once, the line stops offering it. */
  const [undoing, setUndoing] = useState(false);
  const undone = useRef(new Set<string>());
  const send = useSendCommand();
  const offerToUndo = useUndo();
  /** The refused captures put back while this form was open, whose line no longer offers it. */
  const [putBackRows, setPutBack] = useState<ReadonlySet<string>>(new Set());
  const putBackHere = useRef(new Set<string>());
  const form = useRef<HTMLFormElement>(null);
  const { ask, busy } = useCapture();
  const queryClient = useQueryClient();
  const outbox = useOutbox();
  const waiting = useWaitingCaptures();
  const openItemForm = useOpenItem();
  // Opening an Item's form from here is leaving Capture for it: the window closes (issue 1639).
  const openItem = (itemId: string) => {
    openItemForm(itemId);
    saidNow.current.onOpenedItem?.();
  };
  /**
   * The note the capture just made may repeat another ("Warn at Capture when
   * the note just captured repeats another", issue 1115): read from the
   * snapshot the pairs arrive in, for as long as the Captured line stands. A
   * capture still in the outbox is not an Item yet, so nothing is said of it.
   */
  const select = useDrawnSelect();
  const { data: afterCapture } = useQuery({
    ...snapshotQuery(last?.workspaceId ?? ''),
    select,
    enabled: last !== null && !waiting.some((entry) => entry.id === last.id),
  });
  // The Captured line opens the Item's form once it is an Item this tab holds, not while it waits in the
  // outbox or before the read that brings it has landed (issue 1639).
  const held = useWorkspaceHolding(last?.id, last?.workspaceId);
  const opensItem = last !== null && held !== undefined && !waiting.some((entry) => entry.id === last.id);
  // The Item as the tab holds it, for the Adding to panel: read from the held copy only, never fetched.
  const heldCopy = useHeldCopy(held);
  const heldItem = heldCopy?.items.find((item) => item.id === last?.id);
  const heldAdditions = last ? additionsOf(heldCopy?.additions, last.id) : [];
  const [showAll, setShowAll] = useState(false);
  // Show all is for this round of adding: the next opens capped again.
  useEffect(() => {
    if (!adding) setShowAll(false);
  }, [adding]);
  /**
   * The panel opens above the box, which pushes the button that sends, and Stop
   * adding beside it, down by its height; where that leaves them below what the
   * window or page shows, they are scrolled just into view, so the way to send
   * and the way out are never out of sight.
   */
  const sendRow = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (adding) sendRow.current?.scrollIntoView?.({ block: 'nearest' });
  }, [adding]);
  const said = !last
    ? ''
    : adding
      ? `Adding to “${plainWords(last.message)}”`
      : last.added
      ? `Added to “${plainWords(last.message)}”`
      : `Captured “${plainWords(last.message)}” → ${last.inside ? `inside ${last.inside.name}` : last.filed.length > 0 ? last.filed.map((one) => one.name).join(', ') : 'Inbox'}`;
  const repeats =
    last && afterCapture
      ? possibleDuplicatesOf(
          last.id,
          afterCapture.items,
          filingsThatFile(afterCapture.filings, afterCapture.panels, afterCapture.whiteboards?.cards),
          afterCapture.duplicates,
          afterCapture.children,
        )[0]
      : undefined;

  /**
   * With a form docked open, it moves to what was just captured once that has
   * landed ("Let the item's form dock to the side of the screen instead of
   * opening as a dialog", issue 481), leaving the keyboard in the box - only
   * for a note captured here, not for an older one the outbox happens to send
   * while this is open.
   */
  // What the page asked to be told, read when it happens rather than when drawn.
  const saidNow = useRef({ onPutOn, onCaptured, onKept, onOpenedItem });
  saidNow.current = { onPutOn, onCaptured, onKept, onOpenedItem };
  const dock = useDockedItem();
  const dockNow = useRef(dock);
  dockNow.current = dock;
  const madeHere = useRef(new Set<string>());
  useEffect(
    () =>
      outbox.onLanding(({ kind, entry }) => {
        if (kind === 'note' && madeHere.current.has(entry.id) && dockNow.current.openId !== null) {
          dockNow.current.show(entry.id, { keepFocus: true });
        }
        // A note filed from here counts towards the buttons under File on once it has landed.
        if (kind === 'note' && madeHere.current.has(entry.id) && entry.panelIds?.length) {
          void queryClient.invalidateQueries({ queryKey: mostUsedPanelsQuery.queryKey });
        }
      }),
    [outbox, queryClient],
  );

  /**
   * A file dropped or pasted before the note is captured ("Drop files and
   * paste images while capturing a message", issue 557). There is no Item
   * yet to attach it to, so it waits here as a chip, and uploads once
   * Capture has made one.
   */
  const [queued, setQueued] = useState<QueuedFile[]>([]);
  const [queueError, setQueueError] = useState<string | null>(null);
  /** A file being dragged over the form anywhere a drop would queue it. */
  const [filesOver, setFilesOver] = useState(false);
  /** The write Capture is waiting on, while it is writing to the outbox. */
  const keeping = useRef<object | null>(null);
  /**
   * The write that outlasted `KEEP_BOUND_MS`: what it was (`what`) and the id it
   * was given. A press of the identical capture - same note, same kind and
   * target, workspace, priority, due date, Panels and files - tries again under
   * that id, so the stuck write, if it does land late, overwrites the same entry
   * and is not a second one. Anything different is a new id.
   */
  const unkept = useRef<{ what: string; id: string } | null>(null);
  /**
   * Takes the one write at a time, and gives it up with a word once it has
   * outlasted the bound, so the next press is an answer rather than a silence.
   */
  function startKeeping(what: string) {
    const turn = {};
    const stuck = unkept.current;
    const id = stuck?.what === what ? stuck.id : uuidv7();
    keeping.current = turn;
    const timer = setTimeout(() => {
      if (keeping.current !== turn) return;
      keeping.current = null;
      unkept.current = { what, id };
      setRefused(notKeptInTime(outbox.keepingStep(id)));
    }, KEEP_BOUND_MS);
    return {
      id,
      /** The write is over, however it ended. */
      over: () => {
        clearTimeout(timer);
        if (keeping.current === turn) keeping.current = null;
      },
      /** The note is kept, so a press of it again is a new note. */
      kept: () => {
        if (unkept.current?.id === id) unkept.current = null;
      },
    };
  }
  const attachmentInputRef = useRef<HTMLInputElement | null>(null);
  /** + Photo's picker: images only, which is what makes Android open its gallery rather than the Camera, Camcorder and Files menu (issue 2011). */
  const photoInputRef = useRef<HTMLInputElement | null>(null);
  const queuedRef = useRef(queued);
  queuedRef.current = queued;
  // Said to whoever offers Capture's draft away that a file came or went, so the
  // new-version bar can say files are not kept (keptCapture.ts).
  useEffect(() => announce(), [queued.length]);
  // Revokes whatever object URLs are still outstanding on the way out - a
  // queued file's own thumbnail is the one thing here that leaks if nobody
  // frees it.
  useEffect(
    () => () => {
      for (const file of queuedRef.current) if (file.previewUrl) URL.revokeObjectURL(file.previewUrl);
    },
    [],
  );

  /**
   * What an update's reload takes of this form (keptCapture.ts): offered only
   * while mounted, read at the moment of asking so nothing is written while
   * typing, and never the files.
   */
  const draftNow = useRef({ message, priority, due, where, filed, shownAs });
  draftNow.current = { message: noteNow.current, priority, due, where, filed, shownAs };
  useEffect(
    () =>
      offerCapture({
        draft: () => {
          const now = draftNow.current;
          return {
            note: now.message,
            priority: now.priority,
            due: now.due,
            where: now.where,
            panels: now.filed,
            follows: followedNow.current,
            shownAs: now.shownAs,
          };
        },
        hasFiles: () => queuedRef.current.length > 0,
      }),
    [],
  );
  /** The note an update's reload kept comes back once, with the cursor after it. */
  const cursorAtEnd = useRef(false);
  useEffect(() => {
    const kept = takeKeptCapture(tabMemory());
    if (!kept) return;
    changeNote(kept.note);
    setWhere(kept.where);
    setPriority(kept.priority);
    setDue(kept.due);
    setFiled(kept.panels);
    if (kept.follows) setFollowed(kept.follows);
    cursorAtEnd.current = true;
  }, []);
  useEffect(() => {
    if (!cursorAtEnd.current || message === '') return;
    const box = theNote();
    if (!(box instanceof HTMLTextAreaElement)) return;
    cursorAtEnd.current = false;
    box.focus();
    box.setSelectionRange(box.value.length, box.value.length);
  }, [message]);

  const queueFiles = (files: Iterable<File>) => {
    const { accepted, rejections } = checkAttachmentFiles(files);
    setQueueError(rejections.length > 0 ? rejections.join(' ') : null);
    if (accepted.length === 0) return;
    setQueued((was) => [...was, ...accepted.map(toQueued)]);
  };

  /**
   * What was shared into Cockpit ("Share photos, files and links into Cockpit
   * from Android's share sheet", issue 789): files wait as chips through the
   * same check a dropped file gets, words go after whatever is already in the
   * note. Once per mount - a strict-mode second run must not add it again; the
   * page keeps the claim until a capture is made, so a form drawn again before
   * that (Write, Car, Write) has it back.
   */
  const putOn = useRef<Arrived | null>(null);
  useEffect(() => {
    if (!arrived || putOn.current === arrived) return;
    putOn.current = arrived;
    if (arrived.message) setMessage((was) => (was.trim() ? `${was}\n${arrived.message}` : arrived.message));
    if (arrived.files.length > 0) queueFiles(arrived.files);
    saidNow.current.onPutOn?.();
  }, [arrived]);

  /**
   * **Put back**: a refused capture's note and files return to the box, and
   * only then is its entry deleted - so there is no moment where the note is
   * in neither. Where only a file was refused the note already landed, and
   * just the file comes back.
   *
   * **Once per entry.** Its row loses the button the moment it is pressed, and
   * where the entry cannot then be deleted it stays listed without one -
   * pressing again would put the same note in the box twice.
   */
  const putBack = async (entry: OutboxEntry) => {
    if (putBackHere.current.has(entry.id)) return;
    putBackHere.current.add(entry.id);
    setPutBack((was) => new Set(was).add(entry.id));
    // Back in the box already: Undo on the same capture would put it there twice.
    // An addition whose note was refused names its Item gone, so the line has
    // nothing left to add to; one whose file alone was refused still has.
    const itemGone = entry.appendTo !== undefined && !entry.landed;
    setLast((was) => (was?.id === entry.id || (itemGone && was?.id === entry.appendTo) ? null : was));
    if (itemGone && last?.id === entry.appendTo) setAdding(false);
    const back = whatGoesBack(entry);
    if (back.recording) {
      // A spoken note refused before its words came back: its recording is
      // kept under the strip with Retry before the entry goes, so it is never
      // in neither (issue 1045).
      const { bytes, type, seconds } = back.recording;
      try {
        await keptRecordings.keep(new Blob([bytes], { type }), seconds, entry.id, languageOfRecording(back.recording));
      } catch {
        putBackHere.current.delete(entry.id);
        setPutBack((was) => {
          const next = new Set(was);
          next.delete(entry.id);
          return next;
        });
        setRefused(RECORDING_NOT_PUT_BACK);
        return;
      }
    }
    if (back.message !== null) {
      // An empty note was titled by the email's subject, which is no note to put back (issue 2075).
      const note = entry.follows && back.message === entry.follows.subject ? '' : back.message;
      if (note) setMessage((was) => (was.trim() ? `${was}\n${note}` : note));
      setWhere(entry.decided ? entry.workspaceId : null);
      if (entry.follows) setFollowed((was) => was ?? { workspaceId: entry.workspaceId, email: entry.follows! });
      // Back with the note they were set for, unless something has been chosen since.
      if (entry.priority) setPriority((was) => was ?? entry.priority ?? null);
      if (entry.dueDate) setDue((was) => was ?? entry.dueDate!);
      if (entry.category) setCategory((was) => was ?? entry.category!);
      if (entry.parentId) {
        const heldParent = queryClient.getQueryData<WorkspaceSnapshot>(['snapshot', entry.workspaceId])?.items.find((one) => one.id === entry.parentId);
        setInside((was) => was ?? { id: entry.parentId!, name: heldParent ? itemLabel(heldParent) : 'an Item' });
      }
      if (entry.panelIds && entry.panelIds.length > 0) {
        const held = queryClient.getQueryData<WorkspaceSnapshot>(['snapshot', entry.workspaceId]);
        const back = entry.panelIds.map((panelId) => ({
          panelId,
          name: held?.panels?.find((panel) => panel.id === panelId)?.name ?? 'A Panel',
          workspaceId: entry.workspaceId,
        }));
        setFiled((was) => (was.length > 0 ? was : back));
      }
    }
    const files = back.files.map(fileOf);
    setQueued((was) => [...was, ...files.map(toQueued)]);
    setRefused(null);
    try {
      await outbox.remove(entry.id);
    } catch {
      setRefused(STILL_LISTED);
    }
  };

  /** A draft back in the box: after what is already there, and not over a choice made since. */
  const restore = (draft: Captured) => {
    if (draft.note) setMessage((was) => (was.trim() ? `${was}\n${draft.note}` : draft.note));
    setWhere(draft.where);
    if (draft.follows) setFollowed((was) => was ?? { workspaceId: draft.workspaceId, email: draft.follows! });
    if (draft.priority) setPriority((was) => was ?? draft.priority);
    if (draft.due) setDue((was) => was ?? draft.due);
    if (draft.category) setCategory((was) => was ?? draft.category);
    if (draft.inside) setInside((was) => was ?? draft.inside);
    if (draft.filed.length > 0) setFiled((was) => (was.length > 0 ? was : draft.filed));
    setQueued((was) => [...was, ...draft.files.map(toQueued)]);
    setRefused(null);
  };

  /**
   * **Undo** takes the capture back wherever it is, then puts it in the box
   * (decision 6 of issue 1100): the outbox deletes an entry still unsent, waits
   * for one being sent, and an Item that reached the server is dismissed. The
   * box is filled only once that has worked, so a failed Undo loses nothing and
   * can be pressed again; once an Item is taken back it is never dismissed twice.
   */
  const undo = async () => {
    if (!last || undoing || undone.current.has(last.id)) return;
    const back = last;
    undone.current.add(back.id);
    setUndoing(true);
    let unsure = false;
    try {
      const took = await outbox.takeBack(back.id);
      if (took !== 'unsent') {
        try {
          await send({
            name: 'set_dismissed',
            payload: {
              commandId: uuidv7(),
              issuedAt: new Date().toISOString(),
              workspaceId: back.workspaceId,
              itemId: back.id,
              dismissed: true,
            },
          });
          // A dismissed Item no longer counts towards the buttons under File on.
          if (back.filed.length > 0) void queryClient.invalidateQueries({ queryKey: mostUsedPanelsQuery.queryKey });
        } catch (failure) {
          // A send that got no answer may never have landed, so there may be nothing to dismiss.
          if (took === 'sent') throw failure;
          // Not answered at all, so the Item may be on the server undismissed: say so.
          unsure = !(failure instanceof CommandRefused);
        }
      }
    } catch (failure) {
      undone.current.delete(back.id);
      setUndoing(false);
      setRefused(failure instanceof CommandRefused ? failure.message : UNDO_FAILED);
      return;
    }
    restore(back);
    if (unsure) setRefused(UNDO_MAYBE_SENT);
    setLast((was) => (was?.id === back.id ? null : was));
    // Nothing is left on the line to add to.
    setAdding(false);
    setUndoing(false);
  };

  const removeQueued = (id: string) => {
    setQueued((was) => {
      const gone = was.find((file) => file.id === id);
      if (gone?.previewUrl) URL.revokeObjectURL(gone.previewUrl);
      return was.filter((file) => file.id !== id);
    });
  };

  /**
   * Attaches whatever was queued to the Item Capture just made, one at a
   * time and without the box waiting on any of it - a second capture started
   * while these are still uploading reads its own queue, not this one.
   *
   * A file that fails says so by name and leaves the others to keep
   * uploading: the capture already landed, and nothing here can undo it.
   */
  const uploadQueued = async (files: QueuedFile[], itemId: string, workspaceId: string): Promise<boolean> => {
    if (files.length === 0) return true;
    // Collected across the whole batch, not set as each one fails - a
    // rejection two files back must not be a message the next file's own
    // failure quietly clears.
    const failures: string[] = [];
    for (const queuedFile of files) {
      try {
        await uploadAttachment({
          itemId,
          workspaceId,
          attachmentId: queuedFile.id,
          commandId: uuidv7(),
          file: queuedFile.file,
        });
      } catch (failure) {
        failures.push(
          failure instanceof CommandRefused
            ? failure.message
            : `"${queuedFile.file.name}" could not be attached.`,
        );
      } finally {
        if (queuedFile.previewUrl) URL.revokeObjectURL(queuedFile.previewUrl);
      }
    }
    if (failures.length > 0) setQueueError(failures.join(' '));
    void queryClient.invalidateQueries({ queryKey: ['snapshot', workspaceId] });
    return failures.length === 0;
  };

  /**
   * Where it belongs, as against which chip was pressed: a workspace deleted in
   * another tab takes its chip off this row, and what was chosen then falls
   * back to *Any workspace* rather than to a capture the server will refuse.
   * The screen and the capture agree either way.
   */
  const belongsTo = workspaces.some((one) => one.id === where) ? where : null;

  /**
   * The Panels most used this week, offered as buttons under *File on*
   * ("Capture: offer today's and this week's most-used Panels…", issue 1743):
   * read each time Capture opens, and again once a note filed here lands or is
   * undone, drawn at once from the last answer kept, and never waited on. Under *Any workspace* they span every Workspace.
   */
  const { data: used } = useQuery(mostUsedPanelsQuery);
  const offered = panelsToOffer(used?.panels ?? [], belongsTo);

  /**
   * *Follow an email…* and *Write…* ("Mail follow-up: an email picked in Capture makes a second Item", issue 2075) read
   * the mailboxes of the Workspace this is captured against; with none, the entries
   * are not shown. The list takes the place of the note while it is open, and a pick
   * is a field of the note, applied when Capture is pressed.
   */
  const target = belongsTo ?? from ?? null;
  const { data: canFollow } = useQuery({
    queryKey: ['sent-emails-available', target],
    queryFn: () => sentEmailsAvailable(target!),
    enabled: target !== null,
    staleTime: 15_000,
    retry: false,
  });
  const offline = useIsOffline();
  const [following, setFollowing] = useState(false);
  /**
   * The email the note follows, picked in the list (issue 2075): a field of the note like *File on*, applied when Capture is pressed.
   * A mailbox is one Workspace's, so it is the form's only while that Workspace is where this is captured.
   */
  const [followed, setFollowed] = useState<{ workspaceId: string; email: KeptEmail } | null>(null);
  const follows = followed && followed.workspaceId === target ? followed.email : null;
  const followsNow = useRef(follows);
  followsNow.current = follows;
  const followedNow = useRef(followed);
  followedNow.current = followed;

  /** Capture was pressed and is waiting on words still being recorded or transcribed. */
  const waitingOnWords = useRef(false);
  /** *Write…* is making its Item and draft: a second press meanwhile makes no second. */
  const writing = useRef(false);

  const filingConflict = useFilingConflict(filed);
  /**
   * Capture pressed, or *Write…* (`write`: the tab it opened at the press, while the press still allowed it): the note is made an
   * Item and the email started on it, sent at once rather than kept in the outbox, since the draft is made on the Item (issue 2075).
   */
  const submit = async (e?: React.FormEvent, write?: { tab: Window | null }) => {
    e?.preventDefault();
    const closeTheTab = () => write?.tab?.close();
    // Pressed mid-dictation: the recording ends and the press waits for its
    // words, which then join the note as they would have. Where they cannot be
    // had, nothing is captured and the line under the strip says why, so that
    // speech is never dropped without a word.
    if (dictation.busy) {
      if (waitingOnWords.current) {
        closeTheTab();
        return;
      }
      waitingOnWords.current = true;
      const heard = await dictation.finish().finally(() => {
        waitingOnWords.current = false;
      });
      if (!heard) {
        closeTheTab();
        return;
      }
    }
    const trimmed = noteNow.current.trim();
    // Nothing written is nothing to say anything about, unless an email was picked to follow, an email is to be written, or a
    // file is queued (a capture holding only files is titled with the first one's name, issue 2148).
    // Adding to the last Item is words, so files alone start nothing there.
    if (!trimmed && !followsNow.current && !write && (queued.length === 0 || (adding && last))) return;

    /**
     * **A capture this page cannot make is said out loud, never swallowed** -
     * and said as the reason it actually is, because the three do not have the
     * same answer. The button is disabled through all of them, so it is the
     * shortcut that arrives here, and it used to return having done nothing and
     * said nothing: that silence is "Find out why the
     * capture-into-a-named-workspace walk fails intermittently" (issue 219)
     * itself, and every fix that only narrows a window leaves the next one
     * open. The note stays in the box whichever it is, and this is what says
     * why it is still there.
     *
     * **Nowhere to capture into** is the account having no workspace left, not
     * a read in flight: `from` falls back to the first workspace there is, so
     * it is only empty when there are none (`lastVisited.ts`). Deleting your
     * last one from another tab lands you here - this client is told the list
     * changed and nothing sends you anywhere - and "try again" would be a
     * promise nothing can keep.
     */
    if (!from) {
      closeTheTab();
      setRefused(NO_WORKSPACE);
      return;
    }
    // Panels of two stage lists would be refused: said now, with the note kept open to fix ("One flow per Item", issue 1994).
    if (filingConflict) {
      closeTheTab();
      setRefused(filingConflict);
      return;
    }

    if (adding && last && !write) {
      // An email picked and no words: adding is words, so there is nothing to add.
      if (!trimmed) return;
      addToLast(last, trimmed);
      return;
    }

    // The workspace this is captured against, the same one `ask` is given
    // below - read once, so what the queued files upload against on success
    // is exactly what the note itself was captured against.
    const targetWorkspace = belongsTo ?? from;
    // What was queued when Capture was pressed, not the state as it stands
    // by the time an answer comes back - a second capture may have already
    // queued files of its own by then.
    const queuedAtSubmit = queued;
    const priorityAtSubmit = priority;
    const dueAtSubmit = due;
    const filedAtSubmit = filed;
    const insideAtSubmit = inside;
    const categoryAtSubmit = category;
    // *Write…* follows no email picked: the email it starts is its own.
    const followsAtSubmit = write ? null : followsNow.current;
    // The note, or where it is empty the subject of the email it follows, or the title *Write…* gives it until the email is sent.
    // With no words, no email and no draft to write, only files are left: the first one's name, which the server titles it with too.
    const wordless = !trimmed && !followsAtSubmit && !write;
    const named = trimmed || followsAtSubmit?.subject || (wordless ? titleFromFileName(queuedAtSubmit[0]!.file.name) : NEW_EMAIL_TITLE);
    // Only Panels of the Workspace it is captured against: a deleted
    // Workspace's would be skipped by the server anyway.
    const panelIds = filedAtSubmit.filter((one) => one.workspaceId === targetWorkspace).map((one) => one.panelId);
    // The status of the column a heading's + was pressed in: only while File on still holds that column's Panel.
    const opened = filedOnOf(startsOn);
    const column = opened && panelIds.includes(opened.panelId) ? opened.column : undefined;
    const what = {
      message: wordless ? '' : named,
      ...(queuedAtSubmit.length > 0 ? { files: queuedAtSubmit.map(({ id: fileId, file }) => ({ id: fileId, name: file.name, type: file.type })) } : {}),
      // The workspace chosen, or the one this was captured from - and the
      // difference between the two is the whole of `decided`.
      workspaceId: targetWorkspace,
      decided: belongsTo !== null,
      ...(priorityAtSubmit ? { priority: priorityAtSubmit } : {}),
      ...(dueAtSubmit ? { dueDate: dueAtSubmit } : {}),
      ...(panelIds.length > 0 ? { panelIds } : {}),
      ...(insideAtSubmit ? { parentId: insideAtSubmit.id } : {}),
      ...(categoryAtSubmit ? { category: categoryAtSubmit } : {}),
      ...(column ? { started: true, ...(column.stageId ? { stageId: column.stageId } : {}) } : {}),
      ...(followsAtSubmit ? { follows: followsAtSubmit } : {}),
    };
    // What Undo puts back, and what the line says it was filed on.
    const captured = (itemId: string): Captured => ({
      id: itemId,
      message: named,
      note: trimmed,
      follows: followsAtSubmit,
      workspaceId: targetWorkspace,
      where: belongsTo,
      priority: priorityAtSubmit,
      due: dueAtSubmit,
      filed: panelIds.length > 0 ? filedAtSubmit.filter((one) => one.workspaceId === targetWorkspace) : [],
      inside: insideAtSubmit,
      category: categoryAtSubmit,
      files: queuedAtSubmit.map((one) => one.file),
      capturedAt: new Date().toISOString(),
    });
    /**
     * A note kept inside an Item is offered back at once, since the window closes on it and its own Undo goes with it
     * (issue 2088): taken out of the outbox where it is still waiting, else dismissed.
     */
    const offerBack = (itemId: string) => {
      if (!insideAtSubmit) return;
      unfoldAll([insideAtSubmit.id]);
      offerToUndo({
        what: `“${plainWords(named)}” added to ${insideAtSubmit.name}`,
        undo: async () => {
          const took = await outbox.takeBack(itemId);
          if (took === 'unsent') return;
          const dismiss = () =>
            send({
              name: 'set_dismissed',
              payload: { commandId: uuidv7(), issuedAt: new Date().toISOString(), workspaceId: targetWorkspace, itemId, dismissed: true },
            });
          try {
            await dismiss();
          } catch (failure) {
            // Taken back mid-send, the capture may land just after the dismiss: refused as not there yet, it is tried once more.
            if (took !== 'maybe' || !(failure instanceof CommandRefused)) throw failure;
            await new Promise((settled) => setTimeout(settled, 1500));
            await dismiss();
          }
        },
      });
    };
    // Empties the box of what was captured and nothing typed or dropped since.
    const emptied = () => {
      setMessage((was) => (was.trim() === trimmed ? '' : was));
      setPriority((was) => (was === priorityAtSubmit ? null : was));
      setDue((was) => (was === dueAtSubmit ? null : was));
      setFiled((was) => (was === filedAtSubmit ? [] : was));
      setInside((was) => (was === insideAtSubmit ? null : was));
      setCategory((was) => (was === categoryAtSubmit ? null : was));
      setFollowed((was) => (was !== null && was.email === followsAtSubmit ? null : was));
      setRefused(null);
      setQueued((was) => was.filter((file) => !queuedAtSubmit.includes(file)));
      setQueueError(null);
    };

    // *Write…*: the note made an Item at once, then the email started on it, from the mailbox last written from.
    if (write) {
      if (writing.current) {
        closeTheTab();
        return;
      }
      // Held until the email is started or refused (sendDirectly), so a second press meanwhile makes no second Item.
      writing.current = true;
      const held = await queryClient.fetchQuery(snapshotQuery(targetWorkspace)).catch(() => null);
      const mailboxes = held?.mailboxes ?? [];
      const lastUsed = lastMailboxIn(targetWorkspace);
      const mailbox = mailboxes.find((one) => one.sourceAccountId === lastUsed) ?? mailboxes[0];
      if (!mailbox) {
        closeTheTab();
        writing.current = false;
        setRefused(held ? 'No mailbox is connected to write from.' : 'That did not reach the server. Try again.');
        return;
      }
      saidNow.current.onCaptured?.();
      sendDirectly({ mailbox, tab: write.tab });
      return;
    }

    // One write at a time, so a second press during it cannot keep the same
    // note twice.
    if (keeping.current) return;
    const { id, over, kept } = startKeeping(
      JSON.stringify(['capture', trimmed, followsAtSubmit?.conversationId ?? null, targetWorkspace, belongsTo !== null, priorityAtSubmit, dueAtSubmit, panelIds, insideAtSubmit?.id ?? null, categoryAtSubmit, column ?? null, queuedAtSubmit.map((one) => one.id)]),
    );
    // Before the write, since sending starts behind it and can land first.
    madeHere.current.add(id);
    // Said as it is pressed, not as it lands: the share has done its work then,
    // and another tab's or an earlier capture's landing is not this one.
    saidNow.current.onCaptured?.();
    void outbox
      .add({ ...what, id, files: queuedAtSubmit.map(({ id: fileId, file }) => ({ id: fileId, file })) })
      .then(
        () => {
          // Only now, with the note kept: a write that never finished leaves it in the box.
          kept();
          for (const file of queuedAtSubmit) if (file.previewUrl) URL.revokeObjectURL(file.previewUrl);
          emptied();
          setLast(captured(id));
          setAdding(false);
          setRefused(null);
          // The parent opens on it, so the note is seen where it went.
          offerBack(id);
          saidNow.current.onKept?.();
        },
        () => {
          madeHere.current.delete(id);
          sendDirectly();
        },
      )
      .finally(over);

    /** Where the outbox cannot be written: sent at once, and refused offline, as before it existed. */
    function sendDirectly(draft?: { mailbox: Mailbox; tab: Window | null }) {
      ask({ ...what, ...(followsAtSubmit ? { follows: sentOf(followsAtSubmit) } : {}), ...(draft && !trimmed ? { title: NEW_EMAIL_TITLE } : {}) }, {
        asking: emptied,
        captured: (itemId) => {
          setLast(captured(itemId));
          setAdding(false);
          offerBack(itemId);
          // The email started on the Item it made; the tab was opened by the press and is pointed at the draft, or closed (issue 2075).
          if (draft) {
            void emailFromItem(
              queryClient,
              { workspaceId: targetWorkspace, itemId, mailbox: draft.mailbox, label: named, tab: draft.tab, madeForIt: !trimmed },
              (undo) => offerToUndo(undo),
            ).finally(() => {
              writing.current = false;
            });
          }
          // Said only once the files are on the Item too: a window that closed on
          // the note alone would take the line naming a refused file with it.
          void uploadQueued(queuedAtSubmit, itemId, targetWorkspace).then((allAttached) => {
            if (allAttached) saidNow.current.onKept?.();
          });
        },
        refused: (why) => {
          draft?.tab?.close();
          if (draft) writing.current = false;
          setFollowed((was) => was ?? (followsAtSubmit ? { workspaceId: targetWorkspace, email: followsAtSubmit } : null));
          setMessage(trimmed);
          setPriority((was) => was ?? priorityAtSubmit);
          setDue((was) => was ?? dueAtSubmit);
          setFiled((was) => (was.length > 0 ? was : filedAtSubmit));
          setInside((was) => was ?? insideAtSubmit);
          setCategory((was) => was ?? categoryAtSubmit);
          setQueued((was) => [...queuedAtSubmit, ...was]);
          setRefused(why);
        },
      });
    }
  };

  /**
   * The note in the box, added to the Item the Captured line names rather than
   * made an Item of its own (issue 1640): kept in the outbox like a capture,
   * behind the capture it adds to if that has not landed, with the files on
   * that Item and the priority and due date only where the strip picked them.
   * The line then reads *Added to “…”* and offers **Add to this** again. Where
   * the outbox cannot be written it is sent at once, as a capture is.
   */
  function addToLast(target: Captured, trimmed: string) {
    if (keeping.current) return;
    const { id: additionId, over, kept } = startKeeping(
      JSON.stringify(['addition', target.id, trimmed, queued.map((one) => one.id), priority, due]),
    );
    const queuedAtSubmit = queued;
    const priorityAtSubmit = priority;
    const dueAtSubmit = due;
    const what = {
      message: trimmed,
      workspaceId: target.workspaceId,
      decided: target.where !== null,
      ...(priorityAtSubmit ? { priority: priorityAtSubmit } : {}),
      ...(dueAtSubmit ? { dueDate: dueAtSubmit } : {}),
    };
    const emptied = () => {
      setMessage((was) => (was.trim() === trimmed ? '' : was));
      setPriority((was) => (was === priorityAtSubmit ? null : was));
      setDue((was) => (was === dueAtSubmit ? null : was));
      setRefused(null);
      setQueued((was) => was.filter((file) => !queuedAtSubmit.includes(file)));
      setQueueError(null);
    };
    const added = () => {
      const keptAt = new Date().toISOString();
      setLast((was) =>
        was?.id === target.id
          ? { ...was, added: true, additions: [...(was.additions ?? []), { id: additionId, text: trimmed, at: keptAt }] }
          : was,
      );
      setAdding(false);
    };
    saidNow.current.onCaptured?.();
    void outbox
      .add({
        ...what,
        id: additionId,
        appendTo: target.id,
        files: queuedAtSubmit.map(({ id: fileId, file }) => ({ id: fileId, file })),
      })
      .then(
        () => {
          kept();
          for (const file of queuedAtSubmit) if (file.previewUrl) URL.revokeObjectURL(file.previewUrl);
          emptied();
          added();
          saidNow.current.onKept?.();
        },
        () => {
          emptied();
          void send({
            name: 'append_to_item',
            payload: {
              commandId: uuidv7(),
              issuedAt: new Date().toISOString(),
              workspaceId: target.workspaceId,
              itemId: target.id,
              additionId,
              message: trimmed,
              ...(priorityAtSubmit ? { priority: priorityAtSubmit } : {}),
              ...(dueAtSubmit ? { dueDate: dueAtSubmit } : {}),
            },
          }).then(
            () => {
              added();
              void uploadQueued(queuedAtSubmit, target.id, target.workspaceId).then((allAttached) => {
                if (allAttached) saidNow.current.onKept?.();
              });
            },
            (failure: unknown) => {
              setMessage(trimmed);
              setPriority((was) => was ?? priorityAtSubmit);
              setDue((was) => was ?? dueAtSubmit);
              setQueued((was) => [...queuedAtSubmit, ...was]);
              // Offline, the queue refuses it before sending, and says so.
              setRefused(whyNotDone(failure));
            },
          );
        },
      )
      .finally(over);
  }

  /**
   * What the outbox still holds for you, one line each and only while there is
   * one: captures waiting to send, and captures the server refused, whose
   * **Put back** returns them to the box.
   */
  const waitingToSend = waiting.filter((entry) => stateOf(entry).waiting);
  const notSent = waiting.filter((entry) => !stateOf(entry).waiting);
  const putBackAll = () => {
    for (const entry of notSent) if (!putBackRows.has(entry.id)) void putBack(entry);
  };

  /** The plain box, which also stands in while the editor is on its way. */
  const plainBox = (readOnly: boolean) => (
    <textarea
      value={shown}
      onChange={(e) => changeNote(e.target.value)}
      placeholder="What is on your mind?"
      aria-label="What is on your mind?"
      autoFocus={!readOnly}
      readOnly={readOnly}
      rows={4}
      className="w-full flex-1 resize-none rounded-md bg-transparent p-3 text-base leading-[1.5] text-ink outline-none sm:px-5 sm:py-[18px]"
    />
  );

  if (following && target) {
    return (
      <Suspense
        fallback={
          <p role="status" className="mt-3 text-sm text-ink-soft">
            Reading your emails…
          </p>
        }
      >
        <FollowEmail
          workspaceId={target}
          onBack={() => setFollowing(false)}
          onPick={(email) => {
            // The last pick wins: it replaces one already picked.
            setFollowed({ workspaceId: target, email: keptOf(email) });
            setFollowing(false);
          }}
        />
      </Suspense>
    );
  }

  return (
    <form
      ref={form}
      onSubmit={submit}
      onKeyDown={(e) => {
        // Captures without leaving the keys the note is being typed on, and
        // from anywhere on the form rather than from the box alone: choosing
        // a chip moves the focus off the box, and a shortcut that stopped
        // working once you had said what kind of thing it is would be a
        // shortcut for nothing.
        //
        // Enter on its own is a new line here, which is what a box of
        // several lines means.
        if (e.key === 'Enter' && (e.metaKey || e.ctrlKey)) {
          e.preventDefault();
          form.current?.requestSubmit();
        }
      }}
      // A file dropped anywhere on the form queues it as an attachment,
      // never as text - the box holds a thought, not an image. Never left
      // to the browser, which would otherwise open the file in Cockpit's place.
      onDragOver={(event) => {
        if (!takesFiles(event)) return;
        event.preventDefault();
        setFilesOver(true);
      }}
      onDragLeave={(event) => {
        if (!event.currentTarget.contains(event.relatedTarget as Node | null)) setFilesOver(false);
      }}
      onDropCapture={(event) => {
        if (!takesFiles(event)) return;
        event.preventDefault();
        setFilesOver(false);
        if (event.dataTransfer.files.length > 0) queueFiles(Array.from(event.dataTransfer.files));
      }}
      // Pasted anywhere on the form, including with the cursor in the message
      // box, and taken in the capture phase: a file copied with its HTML (an
      // image copied off a web page) is queued here and the formatted editor,
      // which skips an event already handled, never also inserts it. A paste
      // of text only returns before touching the event.
      onPasteCapture={(event) => {
        const files = Array.from(event.clipboardData.files);
        if (files.length === 0) return;
        event.preventDefault();
        queueFiles(files);
      }}
      className={`flex min-h-0 flex-1 flex-col${filesOver ? ' ring-2 ring-accent' : ''}`}
    >
      {/* On a phone the button and any refusal are ordered up under the note
          (`order-*`) and the rest follows in the order it is written here,
          which is the desk's. */}
      {/* **A box of several lines, one step above the page in size and no
          more.** What gets captured is a thought as it was had, which is
          often two sentences and sometimes a paragraph; one line high made
          every one of them scroll sideways past itself while it was being
          written. The room comes from the height, not from the type - at 20px
          against chips of 14 it read as a headline being typed rather than a
          note.

          16px is a floor rather than a preference: mobile Safari zooms the
          whole page whenever a focused field is set smaller than that, so
          this box does not follow the chips down to `text-sm`.

          Resizable at a desk and not on a phone, where there is no room to
          grow into and the handle is one more thing under a thumb. The handle
          is on the box rather than the field: a dragged height is an inline
          `height`, which the field's `flex-1` (a basis of zero) overrides, so
          a handle on the field moved and changed nothing. The box does not
          shrink, so a height past what the window holds scrolls the window
          instead of being squeezed back. */}
      {/* The note and, along its bottom edge, the strip that sets a priority
          and a due date: one box rather than a row of its own, which took too
          much room. The border and the focus ring belong to the box, so the
          strip reads as inside the note rather than under it. */}
      <div className="order-1 mt-2.5 flex w-full flex-col rounded-md border border-shade/10 bg-field shadow-field focus-within:border-accent focus-within:ring-2 focus-within:ring-accent-soft/40 sm:order-none sm:mt-4 sm:min-h-56 sm:shrink-0 sm:resize-y sm:overflow-auto">
        {/* While Add to this is lit: what the next note goes onto, as the form
            remembers it (issue 1799). Greyed and not editable; a click on it
            goes to the box below, but a drag still selects its words to copy.
            Capped and scrolling, so the box and the Capture button stay in view. */}
        {adding && last && (
          <div
            role="group"
            aria-label="Adding to"
            onClick={(e) => {
              if ((e.target as HTMLElement).closest('button')) return;
              if (window.getSelection()?.toString()) return;
              theNote()?.focus();
            }}
            className={`m-2.5 mb-0 flex shrink-0 flex-col gap-1.5 overflow-y-auto rounded-md bg-shade/5 px-3 py-2.5 text-sm text-ink-soft ${
              // A quarter at a desk, where the Capture window's box is already tall and the send button has to stay in view.
              showAll ? '' : 'max-h-[40vh] sm:max-h-[25vh]'
            }`}
          >
            <div className="flex items-center justify-between gap-2">
              <span className="text-[11px] font-semibold tracking-[0.08em] text-ink-faint uppercase">Adding to</span>
              <span className="flex items-center gap-1">
                <button
                  type="button"
                  onClick={() => setShowAll((was) => !was)}
                  className="rounded px-1.5 text-xs text-ink-faint hover:text-ink"
                >
                  {showAll ? 'Show less' : 'Show all'}
                </button>
              </span>
            </div>
            {heldItem?.title && heldItem.title !== last.message && <p className="font-semibold break-words text-ink">{heldItem.title}</p>}
            {heldItem?.description && heldItem.description !== last.message && (
              <p className="whitespace-pre-wrap break-words">{heldItem.description}</p>
            )}
            {heldItem && (heldItem.title !== last.message || (heldItem.description ?? last.message) !== last.message) && (
              <span className="text-[11px] font-semibold tracking-[0.08em] text-ink-faint uppercase">Captured</span>
            )}
            <p className="whitespace-pre-wrap break-words">{last.message}</p>
            {/* The tab's copy where it has caught up, then any kept here it does not hold yet. */}
            {[
              ...heldAdditions.map((one) => ({ text: one.message, at: one.createdAt })),
              ...(last.additions ?? []).filter((mine) => !heldAdditions.some((one) => one.id === mine.id)),
            ].map((one, at) => (
              <p key={at} className="whitespace-pre-wrap break-words">
                <span className="text-[11px] text-ink-faint">Added {addedLabel(one.at, last.capturedAt)} · </span>
                {one.text}
              </p>
            ))}
          </div>
        )}
        {formatted ? (
          <WhateverTheEditorDoes
            onFailure={() => {
              setFormatted(false);
              setFormattingFailed(true);
            }}
          >
            {/* On a phone the box has no height of its own to give, so the
                editor is as tall as the plain box (120px) under its own toolbar
                (33px); at a desk the box's `min-h-56` and its resize handle
                decide, and this fills them. */}
            <div
              className="flex min-h-[9.5rem] flex-1 flex-col sm:min-h-0"
              // The editor is only as tall as its text, so the rest of the box
              // is empty space that should still take the cursor, as the plain
              // box's blank lines do.
              onMouseDown={(e) => {
                if ((e.target as HTMLElement).closest('[contenteditable], button, input, [role="toolbar"]')) return;
                e.preventDefault();
                theNote()?.focus();
              }}
            >
              <Suspense fallback={plainBox(true)}>
                <LazyRichDescription
                  key={generation}
                  initial={shown}
                  label="What is on your mind?"
                  onChange={(markdown) => {
                    fromEditor.current = markdown;
                    changeNote(markdown);
                  }}
                  editable={!busy}
                  fill
                />
              </Suspense>
            </div>
          </WhateverTheEditorDoes>
        ) : (
          plainBox(false)
        )}
        <PriorityAndDue
          priority={priority}
          onPriority={setPriority}
          due={due}
          onDue={setDue}
          disabled={busy}
          dictation={dictation}
          language={language}
          formatted={formatted}
          onFormatted={() => {
            // Opening the editor on the note as it stands, which is not a change to tell it from.
            fromEditor.current = shown;
            refocus.current = true;
            setFormatted((was) => !was);
          }}
          canFormat={!formattingFailed}
        />
      </div>
      {formattingFailed && (
        <p role="alert" className="order-1 pt-1 text-sm text-over-ink sm:order-none">
          Formatting could not be loaded. The note is still here, as Markdown, and still captures.{' '}
          <NewerVersionIfStale />
        </p>
      )}

      {/* The Files line: chips for what is queued, + Add, and the other two
          ways in, shown whether or not anything is queued so that drop, paste
          and a picker are all named before anyone has tried one. */}
      <div
        role="group"
        aria-label="Files"
        // On a phone after File on and Where, which it uses far more often than files.
        className={`order-5 mt-3 flex flex-wrap items-center gap-1.5 rounded-md border border-dashed px-3 py-2 sm:order-none ${
          filesOver ? 'border-accent bg-accent-tint' : 'border-shade/10'
        }`}
      >
        <span
          aria-hidden="true"
          className="text-[11px] font-semibold tracking-[0.11em] text-ink-faint uppercase sm:w-[74px] sm:shrink-0 sm:text-xs"
        >
          Files
        </span>
        {queued.map((file) => (
          <div
            key={file.id}
            className="flex items-center gap-2 rounded-md border border-shade/10 bg-field px-3 py-2 text-sm"
          >
            {file.previewUrl ? (
              <img
                src={file.previewUrl}
                alt=""
                className="h-8 w-8 shrink-0 rounded object-cover"
              />
            ) : (
              <span className="shrink-0 text-lg" aria-hidden="true">
                📄
              </span>
            )}
            <span className="min-w-0">
              <span className="block max-w-40 truncate font-medium text-ink">{file.file.name}</span>
              <span className="block text-xs text-ink-faint">{formatFileSize(file.file.size)}</span>
            </span>
            <button
              type="button"
              onClick={() => removeQueued(file.id)}
              title="Remove"
              aria-label={`Remove ${file.file.name}`}
              className="shrink-0 rounded-md border border-shade/10 px-2 text-sm text-ink-faint hover:border-accent hover:bg-accent-tint hover:text-ink disabled:opacity-50"
            >
              ✕
            </button>
          </div>
        ))}
        <button
          type="button"
          onClick={() => attachmentInputRef.current?.click()}
          className="rounded-md border border-shade/10 px-3 py-1.5 text-sm text-ink-soft hover:border-accent hover:bg-accent-tint disabled:opacity-50"
        >
          + Add
        </button>
        <button
          type="button"
          onClick={() => photoInputRef.current?.click()}
          className="rounded-md border border-shade/10 px-3 py-1.5 text-sm text-ink-soft hover:border-accent hover:bg-accent-tint disabled:opacity-50 sm:hidden"
        >
          + Photo
        </button>
        <span className="text-sm text-ink-faint">
          or drop<span className="hidden sm:inline">, or {PASTE_KEY}</span>
        </span>
        <input
          ref={attachmentInputRef}
          type="file"
          multiple
          aria-label="Files to attach"
          className="hidden"
          onChange={(e) => {
            if (e.target.files && e.target.files.length > 0) queueFiles(e.target.files);
            e.target.value = '';
          }}
        />
        <input
          ref={photoInputRef}
          type="file"
          accept="image/*"
          multiple
          aria-label="Photos to attach"
          className="hidden"
          onChange={(e) => {
            if (e.target.files && e.target.files.length > 0) queueFiles(e.target.files);
            e.target.value = '';
          }}
        />
      </div>
      {queueError && (
        <p role="alert" className="order-1 pt-1 text-sm text-over-ink sm:order-none">
          {queueError}
        </p>
      )}

      {(inside || category) && (
        // What a row's *Add a child item…* or a heading's + set, each taken off alone before keeping.
        <div data-capture-chips className="order-1 flex flex-wrap items-center gap-1.5 pt-2 text-[13px] sm:order-none">
          {inside && (
            <span className="inline-flex items-center gap-1 rounded-full bg-accent-tint px-2 py-0.5 text-accent-deep">
              Child of {inside.name}
              <button type="button" aria-label={`Not a child of ${inside.name}`} className="text-ink-soft hover:text-ink" onClick={() => setInside(null)}>
                ×
              </button>
            </span>
          )}
          {category && (
            <span className="inline-flex items-center gap-1 rounded-full bg-accent-tint px-2 py-0.5 text-accent-deep">
              Category {category}
              <button type="button" aria-label={`No category ${category}`} className="text-ink-soft hover:text-ink" onClick={() => setCategory(null)}>
                ×
              </button>
            </span>
          )}
        </div>
      )}
      <FileOnLine
        where={belongsTo}
        from={from ?? null}
        workspaces={workspaces}
        filed={filed}
        disabled={busy}
        onAdd={(option) => {
          // The first Panel picked under Any workspace settles the Workspace,
          // and the search narrows to it (issue 1101).
          setWhere(option.workspaceId);
          setFiled((was) =>
            was.some((one) => one.panelId === option.panelId)
              ? was
              : [...was.filter((one) => one.workspaceId === option.workspaceId), { panelId: option.panelId, name: option.name, workspaceId: option.workspaceId }],
          );
        }}
        onRemove={(panelId) => setFiled((was) => was.filter((one) => one.panelId !== panelId))}
        offered={offered}
      />

      <Choice label="Where" optional>
        {/* First and selected to start with: the whole point of capturing
            here is not having to answer this yet. */}
        <Chip
          name="Any workspace"
          chosen={belongsTo === null}
          onChoose={() => {
            // Panels settle a Workspace, so none can stay once it is left open; nor can the Item a note goes inside, or its category.
            setFiled([]);
            setInside(null);
            setCategory(null);
            setWhere(null);
          }}
        />
        {workspaces.map((workspace: Workspace) => (
          <Chip
            key={workspace.id}
            name={workspace.name}
            dot={workspace.color}
            chosen={belongsTo === workspace.id}
            onChoose={() => {
              // Panels are of one Workspace: another's do not follow the choice.
              setFiled((was) => was.filter((one) => one.workspaceId === workspace.id));
              // The Item it goes inside is of the Workspace it was opened in, and the category with it.
              if (workspace.id !== startsOn?.workspaceId) {
                setInside(null);
                setCategory(null);
              }
              setWhere(workspace.id);
            }}
          />
        ))}
        <span className="hidden text-xs text-ink-faint sm:inline">
          Leave it on Any workspace and it waits in every Inbox.
        </span>
      </Choice>

      {/* Not shown with no mailbox to read; unavailable offline, since the list is read from the mailboxes. */}
      {(canFollow || follows) && (
        <Choice label="Follow up">
          {follows ? (
            <span className="inline-flex min-w-0 max-w-full items-center gap-1 rounded-full border border-accent bg-accent-tint px-3 py-[3px] text-[13px] text-ink">
              <span className="min-w-0 truncate">
                Follows: {follows.subject} · {follows.person ?? 'nobody named'}
              </span>
              <button type="button" aria-label="Don't follow this email" onClick={() => setFollowed(null)} className="shrink-0 px-1 text-ink-soft hover:text-ink">
                ✕
              </button>
            </span>
          ) : (
            <button
              type="button"
              disabled={busy || offline}
              onClick={() => setFollowing(true)}
              className="inline-flex min-h-9 shrink-0 items-center rounded-full border border-shade/10 bg-field px-3 text-sm text-ink hover:border-accent hover:bg-accent-tint disabled:opacity-50 sm:min-h-0 sm:px-2.5 sm:py-[3px] sm:text-[13px]"
            >
              Follow an email…
            </button>
          )}
          {/* Not beside a picked email, which the note follows: the draft would be a second email for it. */}
          <button
            type="button"
            disabled={busy || offline || follows !== null || adding}
            onClick={() => void submit(undefined, { tab: aTab() })}
            className="inline-flex min-h-9 shrink-0 items-center rounded-full border border-shade/10 bg-field px-3 text-sm text-ink hover:border-accent hover:bg-accent-tint disabled:opacity-50 sm:min-h-0 sm:px-2.5 sm:py-[3px] sm:text-[13px]"
          >
            Write…
          </button>
          {offline && <span className="text-xs text-ink-faint">Needs a connection.</span>}
        </Choice>
      )}

      {/* On a phone the button is fixed in the header's right-hand slot (styles.css, `data-header-action`), so no
          keyboard or toolbar covers it, and this row holds only what is said beside it; below the Where row, beside
          the note's own hint, at a desk. */}
      <div ref={sendRow} className="order-2 mt-3 flex flex-wrap items-center gap-x-3.5 gap-y-2 sm:order-none sm:mt-[22px]">
        <button
          type="submit"
          disabled={busy}
          // On a phone this is the header's right-hand slot, where every phone form keeps its answer, above any keyboard.
          data-header-action=""
          className="milled min-h-13 w-full rounded-md bg-accent text-[17px] font-medium text-on-accent hover:bg-accent-hover disabled:opacity-50 sm:min-h-0 sm:w-auto sm:flex-none sm:rounded-md sm:px-[22px] sm:py-[11px] sm:text-[15px]"
        >
          {adding && last ? 'Add to this Item' : 'Capture'}
        </button>
        {last ? (
          <div className="flex min-w-0 max-w-full flex-col gap-1">
            {repeats && (
              <p role="status" className="flex min-w-0 max-w-full items-center gap-2 text-sm text-ink-soft">
                <span className="min-w-0 break-words">
                  Looks like “{itemLabel(repeats)}” ({whenCaptured(repeats.createdAt, Date.now())})
                </span>
                <button
                  type="button"
                  onClick={() => openItem(repeats.id)}
                  className="shrink-0 rounded-md border border-shade/10 px-2 py-0.5 text-sm text-ink-soft hover:border-accent hover:bg-accent-tint hover:text-accent-deep"
                >
                  Open it
                </button>
              </p>
            )}
            <p role="status" className="flex min-w-0 max-w-full items-center gap-2 text-sm text-ink-soft">
              {opensItem ? (
                <button
                  type="button"
                  onClick={() => openItem(last.id)}
                  className="min-w-0 truncate text-left hover:text-accent-deep hover:underline"
                >
                  {said}
                </button>
              ) : (
                <span className="min-w-0 truncate">{said}</span>
              )}
              {/* Undo of an addition takes back the addition alone, which a
                  later change brings; until then the line offers none. */}
              {!last.added && !adding && (
                <button
                  type="button"
                  disabled={undoing}
                  onClick={() => void undo()}
                  className="shrink-0 rounded-md border border-shade/10 px-2 py-0.5 text-sm text-ink-soft hover:border-accent hover:bg-accent-tint hover:text-accent-deep disabled:opacity-50"
                >
                  Undo
                </button>
              )}
              {/* Here rather than in the strip, so it is never easier to reach
                  than a capture of its own (issue 1638). Lit while the next
                  capture is to go on this Item. */}
              {/* While adding, the way out sits right under the button that sends. */}
              {adding ? (
                <button
                  type="button"
                  onClick={() => setAdding(false)}
                  className="shrink-0 rounded-md border border-shade/20 px-2.5 py-1 text-sm font-medium text-ink hover:border-accent hover:bg-accent-tint"
                >
                  Stop adding · new Item
                </button>
              ) : (
                <button
                  type="button"
                  disabled={undoing}
                  onClick={() => setAdding(true)}
                  className="shrink-0 rounded-md border border-shade/10 px-2 py-0.5 text-sm text-ink-soft hover:border-accent hover:bg-accent-tint hover:text-accent-deep disabled:opacity-50"
                >
                  Add to this
                </button>
              )}
            </p>
          </div>
        ) : (
          <span className="hidden text-[13px] text-ink-faint sm:inline">
            {SHORTCUT} · the box empties and the cursor stays put
          </span>
        )}
      </div>

      {refused && (
        <p role="alert" className="order-3 pt-2 text-sm text-over-ink sm:order-none">
          {refused}
        </p>
      )}

      {/* Only while there is one: a heading over nothing says you have done nothing. */}
      {(waitingToSend.length > 0 || notSent.length > 0) && (
        <div className="order-5 mt-[18px] flex flex-col gap-1 border-t border-shade/8 pt-3 text-sm text-ink-soft sm:order-none sm:mt-auto">
          {waitingToSend.length > 0 && <p role="status">{waitingToSend.length} waiting to send</p>}
          {notSent.length > 0 && (
            <p className="flex flex-wrap items-center gap-2 text-over-ink">
              <span>{notSent.length} not sent</span>
              {notSent.some((entry) => !putBackRows.has(entry.id)) && (
                <>
                  <span aria-hidden="true">·</span>
                  <button
                    type="button"
                    onClick={putBackAll}
                    className="shrink-0 rounded-md border border-shade/10 px-2 py-0.5 text-ink-soft hover:border-accent hover:bg-accent-tint hover:text-accent-deep"
                  >
                    Put back
                  </button>
                </>
              )}
              <span className="w-full text-xs">
                {notSent.flatMap((entry) => { const state = stateOf(entry); return state.waiting ? [] : [state.notSent]; }).join(' ')}
              </span>
            </p>
          )}
        </div>
      )}
    </form>
  );
}

/** What is said where Undo could not take the capture back. */
export const UNDO_FAILED = 'That could not be undone. Try again.';

/** And where the send never got an answer, so the note may be in the Inbox as well as back in the box. */
export const UNDO_MAYBE_SENT = 'Back in the box, but it may already have reached the Inbox - check there first.';

/**
 * And what it says when there is no workspace to capture into at all. Named
 * where one is made, rather than inviting a retry that cannot come good.
 *
 * The `+` rather than a menu: making a workspace is the strip's own control,
 * and the window this used to name is gone ("Change a workspace or a dashboard
 * on the tab it is", issue 267).
 */
export const NO_WORKSPACE =
  'No workspace to capture into — your note is safe. Make one with the + beside the tabs.';

/** What is said where a capture was put back but could not be taken off the list. */
export const STILL_LISTED = 'Put back in the box, but it could not be taken off this list — it will not be sent.';

/**
 * The key that captures, said the way this keyboard says it. A Mac reads ⌘ and
 * nothing else does, and a hint naming the wrong key is worse than none.
 */
const SHORTCUT = isAMac() ? '⌘↵' : 'Ctrl ↵';

function isAMac(userAgent = typeof navigator !== 'undefined' ? navigator.userAgent : ''): boolean {
  return /Mac|iPhone|iPad/.test(userAgent);
}

/** The key that pastes, said the way `SHORTCUT` says its own. */
export function pasteKeyFor(userAgent: string): string {
  return isAMac(userAgent) ? '⌘V' : 'Ctrl V';
}

const PASTE_KEY = isAMac() ? '⌘V' : 'Ctrl V';

/** The mic while listening: filled, where a lit chip is only tinted, so it cannot be mistaken for a choice made. */
const LIT_BUTTON_SOLID = 'border-accent bg-accent text-on-accent';

/**
 * The strip along the bottom of the note: three priority flags, then **Due**
 * with its shortcuts and a date picker. Every choice is one click and pressing
 * the lit one again clears it, so there is no *None* to offer.
 *
 * The level's name is the flag's hover title rather than a word beside it. A
 * day that is none of the shortcuts shows on the picker's own button, with a ✕
 * beside it.
 */
function PriorityAndDue({
  priority,
  onPriority,
  due,
  onDue,
  disabled,
  dictation,
  language,
  formatted,
  onFormatted,
  canFormat,
}: {
  priority: Priority | null;
  onPriority: (priority: Priority | null) => void;
  due: string | null;
  onDue: (due: string | null) => void;
  disabled: boolean;
  dictation: RecordedDictation;
  language: DictationLanguageChoice;
  formatted: boolean;
  onFormatted: () => void;
  /** False once the editor has failed to load, which asking again would not mend. */
  canFormat: boolean;
}) {
  return (
    <>
    <div className="flex flex-wrap items-center gap-x-2 gap-y-1.5 px-3 pb-2">
      <PriorityFlags priority={priority} onPriority={onPriority} disabled={disabled} />

      {/* On a phone the date shortcuts are the strip's top row and the flags,
          Aa and the mic the bottom one; at a desk it is one row, flags first. */}
      <DueChips due={due} onDue={onDue} disabled={disabled} className="order-first w-full sm:order-none sm:w-auto" />

      {/* Flattened (`contents`), so that the mic's status below can wrap onto
          a row of its own on a phone and sit beside the mic at a desk. */}
      <div className="contents">
        <button
          type="button"
          disabled={disabled || !canFormat}
          aria-pressed={formatted}
          aria-label="Format the note"
          title={formatted ? 'Back to plain text' : 'Format the note'}
          onClick={onFormatted}
          className={`${STRIP_BUTTON} ml-auto w-9 font-serif sm:w-7 ${formatted ? LIT_BUTTON : QUIET_BUTTON}`}
        >
          Aa
        </button>
        {dictation.available && <Dictate dictation={dictation} disabled={disabled} language={language} />}
      </div>
    </div>
    {dictation.error && (
      <p role="alert" className="px-3 pb-2 text-sm text-over-ink">
        {dictation.error}
      </p>
    )}
    {dictation.notice && !dictation.error && (
      <p role="status" className="px-3 pb-2 text-sm text-ink-soft">
        {dictation.notice}
      </p>
    )}
    {/* Each recording kept for want of its words, oldest first, with Retry
        ("Keep a recording Write could not transcribe, with Retry", issue
        1044): drawn only while one waits, and whether or not the mic is, since
        what is kept is yours either way. */}
    {dictation.waiting.length > 0 && (
      <div role="group" aria-label="Not yet transcribed" className="flex flex-col gap-1 px-3 pb-2">
        {dictation.waiting.map((one) => (
          <div key={one.id} className="flex items-center gap-2 text-sm">
            <span className="min-w-0 flex-1 text-ink-soft">
              A recording of {clock(one.seconds)}, not yet transcribed
            </span>
            {one.retrying ? (
              <span className="text-xs text-ink-faint">Transcribing…</span>
            ) : (
              <button
                type="button"
                onClick={() => dictation.retry(one.id)}
                className={`${STRIP_BUTTON} ${QUIET_BUTTON}`}
              >
                Retry
              </button>
            )}
          </div>
        ))}
      </div>
    )}
    </>
  );
}

/**
 * The mic at the right end of the strip, drawn only where the browser can record
 * and the page has a transcriber. It is filled and pulsing once the recorder has
 * started, with the time recorded beside it; on stop it gives way to
 * *Transcribing…* until the words are in the note ("Dictate in Write with
 * Whisper", issue 1041). The EN/NL tag beside it names the language
 * Whisper writes in, or neither lit leaves Whisper to hear which ("Dictation: Whisper writes spoken Dutch or English as gibberish in another language", issue 2076); it cannot change mid-recording.
 */
function Dictate({
  dictation,
  disabled,
  language,
}: {
  dictation: RecordedDictation;
  disabled: boolean;
  language: DictationLanguageChoice;
}) {
  const { listening, transcribing } = dictation;
  return (
    <div role="group" aria-label="Dictation" className="contents">
      {/* The one live region. Under the buttons on a phone, so they never move
          while recording; beside the mic at a desk. */}
      <span
        aria-live="polite"
        className={
          listening || transcribing
            ? 'order-last w-full text-sm tabular-nums text-ink-soft sm:order-none sm:-ml-0.5 sm:w-auto sm:text-xs sm:text-ink-faint'
            : 'sr-only'
        }
      >
        {listening ? `Listening · ${clock(dictation.seconds)}` : transcribing ? 'Transcribing…' : ''}
      </span>
      {/* The mic and its tag wrap onto a second row together, never one without the other. */}
      <span className="inline-flex shrink-0 items-center gap-1.5 sm:gap-2">
        <button
          type="button"
          onClick={dictation.toggle}
          disabled={(disabled && !listening) || transcribing}
          aria-pressed={listening}
          aria-label="Dictate"
          title={listening ? 'Stop dictating' : 'Dictate the note'}
          className={`${STRIP_BUTTON} -ml-0.5 w-9 sm:w-7 ${
            listening ? `${LIT_BUTTON_SOLID} motion-safe:animate-pulse` : QUIET_BUTTON
          }`}
        >
          <svg viewBox="0 0 16 16" className="size-4" aria-hidden="true">
            <rect
              x="5.5"
              y="1.5"
              width="5"
              height="8"
              rx="2.5"
              fill={listening ? 'currentColor' : 'none'}
              stroke="currentColor"
              strokeWidth="1.4"
            />
            <path
              d="M3 7.5a5 5 0 0 0 10 0M8 12.5v2"
              fill="none"
              stroke="currentColor"
              strokeWidth="1.4"
              strokeLinecap="round"
            />
          </svg>
        </button>
        {/* Beside the mic, and no more able to change mid-recording than the language it records under. */}
        <DictationLanguageTag
          choice={language}
          disabled={disabled || listening || transcribing}
          buttonClass={(selected) =>
            `${STRIP_BUTTON} font-medium tracking-[0.05em] max-sm:px-1 ${selected ? LIT_BUTTON : QUIET_BUTTON}`
          }
        />
      </span>
    </div>
  );
}

/** A file dropped or pasted before there is an Item to attach it to, waiting as a chip until Capture makes one. */
interface QueuedFile {
  /** Also the attachment id it uploads under, once there is an Item to send it against. */
  id: string;
  file: File;
  /** An object URL for an image's own thumbnail, or null for anything else - freed once removed, uploaded, or the form unmounts. */
  previewUrl: string | null;
}

/** The capture just made, as this form remembers it: the line's words, and the draft Undo puts back. */
interface Captured {
  /** The Item's id. */
  id: string;
  message: string;
  /** What was typed, which Undo puts back: the line's `message` is the email's subject where nothing was (issue 2075). */
  note: string;
  /** The email it follows, which Undo puts back under the note. */
  follows: KeptEmail | null;
  /** The workspace it was captured against. */
  workspaceId: string;
  /** Where was chosen: null for *Any workspace*. */
  where: string | null;
  priority: Priority | null;
  due: string | null;
  filed: FiledOn[];
  /** The Item it went inside and the category it took, which Undo puts back as chips (issue 2088). */
  inside: { id: string; name: string } | null;
  category: string | null;
  /** The files it was captured with, to queue again. */
  files: File[];
  /** A note has since been added to it from this line (issue 1640): the line says so, and offers no Undo. */
  added?: boolean;
  /**
   * The notes added to it from this form, oldest first, with when each was kept
   * (issue 1799): what the *Adding to* panel lists under the note. Empty for a
   * new capture, and gone with the line.
   */
  additions?: { id: string; text: string; at: string }[];
  /** When it was kept, so an addition on another day is headed with its date, as Details heads it. */
  capturedAt: string;
}

/** A dropped, pasted, chosen or put-back file, as a chip in the box. */
function toQueued(file: File): QueuedFile {
  return {
    id: uuidv7(),
    file,
    previewUrl: file.type.startsWith('image/') ? URL.createObjectURL(file) : null,
  };
}

/**
 * One labelled row of chips.
 *
 * The label stands beside the chips at a desk and above them on a phone, which
 * is the one difference between the two artboards' rows: a 74px column of label
 * beside a wrapping row of chips leaves no room for the chips.
 */
function Choice({
  label,
  optional = false,
  children,
}: {
  label: string;
  optional?: boolean;
  children: React.ReactNode;
}) {
  return (
    <div className="order-4 mt-3 flex flex-col gap-1.5 sm:order-none sm:flex-row sm:flex-wrap sm:items-center sm:gap-2">
      <span
        aria-hidden="true"
        className="text-[11px] font-semibold tracking-[0.11em] text-ink-faint uppercase sm:w-[74px] sm:shrink-0 sm:text-xs"
      >
        {label}
        {optional && (
          <span className="text-[11px] font-normal tracking-normal normal-case sm:hidden">
            {' '}
            — optional
          </span>
        )}
      </span>
      {/* Named for a screen reader by the same word the label shows, which is
          why the label itself is hidden from one: a group and a stray line of
          text saying the same thing is the word twice. */}
      <div
        role="group"
        aria-label={label}
        className="flex min-w-0 flex-wrap items-center gap-1.5 sm:flex-1"
      >
        {children}
      </div>
    </div>
  );
}

/**
 * One choice, pressed or not. A button rather than a radio: what these choose
 * is one of a list that can grow while you look at it, and `aria-pressed` says
 * which is chosen without a fieldset around every row.
 */
function Chip({
  name,
  dot,
  chosen,
  onChoose,
}: {
  name: string;
  dot?: string;
  chosen: boolean;
  onChoose: () => void;
}) {
  return (
    <button
      type="button"
      aria-pressed={chosen}
      onClick={onChoose}
      /* 36px high on a phone and as small as the Due shortcuts at a desk: a
         chip is one of a row of targets under a thumb there, and one of a row
         of words beside a pointer here. */
      className={`inline-flex min-h-9 shrink-0 items-center gap-1.5 rounded-full border px-3 text-sm sm:min-h-0 sm:px-2.5 sm:py-[3px] sm:text-[13px] ${
        chosen
          ? 'border-accent bg-accent-tint font-medium text-accent-deep'
          : 'border-shade/10 bg-field text-ink'
      }`}
    >
      {dot && (
        <span
          aria-hidden="true"
          className="size-2 shrink-0 rounded-full"
          style={{ backgroundColor: dot }}
        />
      )}
      {name}
    </button>
  );
}
