import { createContext, useContext, useEffect, useSyncExternalStore } from 'react';
import { useQueryClient } from '@tanstack/react-query';
import type { UseStore } from 'idb-keyval';
import { ACCOUNT_WIDE, uuidv7, type CommandResult, type DictationLanguage, type Priority } from '@cockpit/shared';
import { changes } from './api/changes';
import { CommandRefused, sendCommand, uploadAttachment } from './api/client';
import { readForAnnouncement } from './api/snapshotReads';
import { deviceTimeZone } from './deviceTimeZone';
import { createDeviceStore, del, onPage, pageIsFrozen, set, values } from './onDeviceStore';
import { currentStanding, onStandingChange } from './offline';
import {
  ADDITION_ENTRY_VERSION,
  EMAIL_ENTRY_VERSION,
  ENTRY_VERSION,
  FILES_ONLY_ENTRY_VERSION,
  NOTHING_HEARD,
  RECORDED_ENTRY_VERSION,
  SEND_TIMEOUT_MS,
  TimedOut,
  additionPayload,
  capturePayload,
  isAddition,
  itemOf,
  keptPayload,
  landedWhole,
  languageOfRecording,
  needsWords,
  nextWait,
  outcomeOf,
  transcribeTimeoutMs,
  uploadTimeoutMs,
  readEntry,
  shownTo,
  drawnBeforeItLands,
  showsOnItsItem,
  toSend,
  waitsBehind,
  type KeptEmail,
  type OutboxEntry,
  type WaitingFile,
} from './captureOutbox';

/**
 * The capture outbox and the one thing that sends it ("Keep a capture made
 * offline, and send it once a connection gets through", issue 610). Pressing
 * Capture writes here and nothing else; this sends what is waiting, app-wide,
 * one tab at a time and oldest first. The rules it follows are
 * `captureOutbox.ts`'s.
 *
 * **Its own IndexedDB database, never the query cache's**, because the two have
 * opposite owners: the saved reads are wiped whenever the logon page opens
 * (`session/forget.ts`), and a capture survives that - it belongs to whoever
 * made it, and only their own explicit sign-out deletes it (`Layout.tsx`).
 */

/** Where the entries are kept: IndexedDB in the app, anything shaped like it in a test. */
export interface OutboxStore {
  all(): Promise<unknown[]>;
  put(entry: OutboxEntry): Promise<void>;
  remove(id: string): Promise<void>;
}

/**
 * The browser's own. Opened on first use rather than on import, so a browser
 * with no IndexedDB - and a test environment with none - fails on the write,
 * where capture falls back to sending directly, rather than on loading the app.
 */
export function browserOutboxStore(): OutboxStore {
  let store: UseStore | null = null;
  const open = () => (store ??= createDeviceStore('cockpit-capture-outbox', 'entries'));
  return {
    all: async () => values(open()),
    put: async (entry) => set(entry.id, entry, open()),
    remove: async (id) => del(id, open()),
  };
}

/**
 * What the outbox sends with: the API client in the app. Each send is handed
 * a signal that aborts it once the outbox has given up on it, so a send
 * abandoned for taking too long is not still running beside its own retry.
 */
export interface Sender {
  capture: (payload: ReturnType<typeof capturePayload>, signal: AbortSignal) => Promise<CommandResult | undefined>;
  /** A note added to an Item (issue 1640). */
  append: (payload: ReturnType<typeof additionPayload>, signal: AbortSignal) => Promise<CommandResult | undefined>;
  upload: (args: Parameters<typeof uploadAttachment>[0] & { signal: AbortSignal }) => Promise<unknown>;
  /** A spoken note's recording, as words. */
  transcribe: (recording: Blob, signal: AbortSignal, language?: DictationLanguage) => Promise<string>;
}

export const serverSender: Sender = {
  capture: async (payload, signal) => {
    // Into a Workspace just added, behind its add: sent first, the server would not know the Workspace yet.
    await changes.afterAdding(payload.workspaceId);
    return sendCommand('capture_item', payload, signal);
  },
  append: async (payload, signal) => {
    await changes.afterAdding(payload.workspaceId);
    return sendCommand('append_to_item', payload, signal);
  },
  upload: uploadAttachment,
  // Fetched when a recording is first sent, so none of it is in the first bundle.
  transcribe: async (recording, signal, language) =>
    (await import('./api/transcription')).transcribeRecording(recording, signal, language),
};

/**
 * Runs a pass with no other tab's pass running at the same time. A `signal` ends a request still
 * waiting for its turn, so a page about to be frozen is not granted it.
 */
export type Lock = <T>(work: () => Promise<T>, signal?: AbortSignal) => Promise<T>;

/** One at a time within this tab alone: what a browser without Web Locks gets. */
export function inTabLock(): Lock {
  let tail: Promise<unknown> = Promise.resolve();
  return <T,>(work: () => Promise<T>) => {
    const run = tail.then(work, work);
    tail = run.catch(() => undefined);
    return run;
  };
}

/** Across every tab of this browser, where it offers Web Locks; one lock per name. */
export function browserLock(name = 'cockpit-capture-outbox'): Lock {
  const locks = typeof navigator === 'undefined' ? undefined : navigator.locks;
  if (!locks) return inTabLock();
  return <T,>(work: () => Promise<T>, signal?: AbortSignal) =>
    locks.request(name, signal ? { signal } : {}, work) as Promise<T>;
}

/**
 * The device's time zone as an entry keeps it, read as the entry is written -
 * the moment Capture is pressed or the recording handed over - so a capture
 * sent later from elsewhere is still read on the calendar it was made on
 * ("Read a due date you say when you capture, on your own calendar", issue
 * 1077).
 */
function zoneNow(): { timeZone?: string } {
  const timeZone = deviceTimeZone();
  return timeZone ? { timeZone } : {};
}

/** A capture as the form hands it over. */
export interface NewCapture {
  id: string;
  /** Empty for a capture holding only files (issue 2148), which is titled with the first file's name. */
  message: string;
  workspaceId: string;
  decided: boolean;
  priority?: Priority;
  dueDate?: string;
  /** The Panels *File on* chose; the capture is filed on them as it lands. */
  panelIds?: readonly string[];
  /** Where a row's *Add a child item…* or a heading's + said it goes (issue 2088). */
  parentId?: string;
  category?: string;
  started?: boolean;
  stageId?: string;
  /** The email the note follows, which the Item is made following as it lands (issue 2075). */
  follows?: KeptEmail;
  files: { id: string; file: File }[];
  /**
   * The Item this note is added to, where **Add to this** was pressed (issue
   * 1640): then `id` is the addition's, and the files go on that Item.
   */
  appendTo?: string;
}

/** A note spoken in the Car view, handed over as its recording in place of its words. */
export interface NewRecordedCapture {
  /** Fixed when it is handed over, so however often and from whichever tab it is sent, it is one Item. */
  id: string;
  workspaceId: string;
  decided: boolean;
  recording: Blob;
  seconds: number;
  /** The language it was recorded under, which it keeps whatever is chosen by the time it is sent; none where none was named. */
  language?: DictationLanguage | undefined;
}

/**
 * What became of a spoken note's first try at its words: they came back
 * (`words`), it held nothing (`nothing`), or it is kept to try again
 * (`waiting`) - for want of a connection, a transcriber, or the turn of
 * another capture ahead of it.
 */
export type Heard = 'words' | 'nothing' | 'waiting';

/**
 * What one tab tells the others: that what is stored changed; that a capture
 * landed whole - which only the tab that sent it would otherwise hear, and
 * which another tab with Capture open needs to show its time; or that a
 * sign-out is discarding everything, so whatever they are sending stops and
 * releases the lock the discard waits for.
 */
export type OutboxNews =
  | { kind: 'changed' }
  | { kind: 'landed'; entry: OutboxEntry; at?: string | undefined }
  | { kind: 'discarding' };

/**
 * A capture reaching the server: its note (`note`), or the whole of it
 * (`whole`). `at` is when the server stored the note, if its answer said.
 */
export interface Landing {
  kind: 'note' | 'whole';
  entry: OutboxEntry;
  at?: string | undefined;
}

type PassResult = 'clear' | 'waits';

/** What sending one entry came to: done with for now, the connection gone, or its words not to be had yet. */
type EntryResult = 'done' | 'waits' | 'skipped';

/** Where a write to the outbox is, for saying where one is stuck: its files read, or the entry stored. */
export type KeepingStep = 'files' | 'store';

export class CaptureOutbox {
  /** The step each write in progress is on; gone once it settles. */
  private readonly steps = new Map<string, { turn: object; step: KeepingStep }>();
  private entries: OutboxEntry[] = [];
  private shown: OutboxEntry[] = [];
  private owner: string | null = null;
  private readonly changed = new Set<() => void>();
  private readonly landings = new Set<(landing: Landing) => void>();
  private running: Promise<void> | null = null;
  private again = false;
  /** Whether a pass in progress was cut short by the page being frozen. */
  private interrupted = false;
  private wait: number | null = null;
  private timer: ReturnType<typeof setTimeout> | null = null;
  /** Whether the last pass waited on a server that answered (429, 5xx and the like) rather than on no answer at all. */
  private waitedOnAnAnswer = false;
  /** Every request for the turn to send still waiting, so a page about to be frozen can withdraw them. */
  private readonly turnRequests = new Set<AbortController>();
  /** Every send in flight, so a confirmed sign-out can stop them. */
  private readonly inFlight = new Map<AbortController, () => void>();
  /** Which read of storage is the latest, so one that finishes late is not applied over it. */
  private reads = 0;
  /** The entry whose note is on its way to the server in this tab right now. */
  private sending: string | null = null;
  /** The spoken notes handed over in this tab whose first try at their words is still to be told. */
  private readonly hearing = new Map<string, (heard: Heard) => void>();

  constructor(
    private readonly deps: {
      store: OutboxStore;
      sender: Sender;
      lock: Lock;
      /** False only where the browser says it is offline, when no attempt is made. */
      online: () => boolean;
      /** Told whenever this tab changed what is stored or landed a capture, for the other tabs. */
      announce?: (news: OutboxNews) => void;
      timeoutMs?: number;
      /** Whether this page is frozen or leaving, when nothing is sent ("Capture stops keeping notes while Cockpit is also open in a frozen background tab on Android: let go of the phone's storage when hidden, and pick it up on return", issue 1804).  A page only hidden keeps sending. */
      frozen?: () => boolean;
    },
  ) {}

  /** For `useSyncExternalStore`: the same array until something changes. */
  readonly subscribe = (listener: () => void) => {
    this.changed.add(listener);
    return () => this.changed.delete(listener);
  };

  /** The signed-in person's entries, oldest first; none while nobody is signed in. */
  readonly getShown = () => this.shown;

  /** Called with every capture that reaches the server, in this tab. */
  onLanding(listener: (landing: Landing) => void): () => void {
    this.landings.add(listener);
    return () => this.landings.delete(listener);
  }

  /** Who is signed in, which is whose entries are sent and shown; null for nobody. */
  signedInAs(owner: string | null): void {
    if (owner === this.owner) return;
    this.owner = owner;
    this.show();
    if (owner === null) {
      this.clearTimer();
      return;
    }
    void this.refresh().then(() => this.send());
  }

  get signedIn(): string | null {
    return this.owner;
  }

  /** Whether anything of the signed-in person's is still to go. */
  hasWaiting(): boolean {
    return toSend(this.entries, this.owner).length > 0;
  }

  /**
   * Whether another request of the app's getting through should send now:
   * only where something waits for want of any answer. Where the server
   * answered and asked for patience, the backoff decides.
   */
  sendsOnAnotherSuccess(): boolean {
    return this.hasWaiting() && !this.waitedOnAnAnswer;
  }

  /**
   * Re-reads what is stored, which another tab may have changed, and hands
   * back what it read. Only the latest of overlapping reads is shown.
   */
  async refresh(): Promise<OutboxEntry[]> {
    const read = (this.reads += 1);
    let entries: OutboxEntry[];
    try {
      const raw = await this.deps.store.all();
      entries = raw.flatMap((one) => {
        const entry = readEntry(one);
        return entry ? [entry] : [];
      });
    } catch {
      // Storage that cannot be read holds nothing this tab can show or send.
      entries = [];
    }
    if (read === this.reads) {
      this.entries = entries;
      this.show();
    }
    return entries;
  }

  /** What another tab said: re-read, show a capture it landed as landed here too, or stop sending. */
  heard(news: OutboxNews): void {
    if (news.kind === 'landed') this.tell({ kind: 'whole', entry: news.entry, at: news.at });
    else if (news.kind === 'discarding') this.abortInFlight();
    else void this.refresh();
  }

  private abortInFlight(): void {
    for (const sending of this.inFlight.keys()) sending.abort();
  }

  /**
   * The page is about to be frozen or discarded (not merely hidden): whatever is being
   * sent is given up on and its turn to send released, so a capture kept in
   * the copy in front is not held behind this one's lock. Given up on as
   * waiting, never refused - the capture goes out when the page is
   * running again, which `send` then does.
   */
  freeze(): void {
    this.interrupted = this.running !== null;
    this.clearTimer();
    // A request still waiting for its turn must not be granted to a page that is frozen.
    for (const asking of this.turnRequests) asking.abort();
    // Ended, not only aborted: a send that does not look at its signal must not keep the turn to send.
    for (const giveUp of [...this.inFlight.values()]) giveUp();
  }

  private away(): boolean {
    return this.deps.frozen?.() ?? false;
  }

  /**
   * Keeps a capture. Resolves once it is stored - which is the moment the box
   * may empty - and throws where it could not be, so the form can send it
   * directly instead. Sending starts behind it, never waited for.
   */
  async add(capture: NewCapture): Promise<void> {
    const owner = this.owner;
    if (owner === null) throw new Error('nobody is signed in to keep a capture for');
    // A hung write and its retry share an id, so each only moves or ends its own step.
    const turn = {};
    const at = (step: KeepingStep) => {
      const now = this.steps.get(capture.id);
      if (now?.turn === turn) this.steps.set(capture.id, { turn, step });
    };
    this.steps.set(capture.id, { turn, step: 'files' });
    try {
      await this.keep(capture, owner, at);
    } finally {
      if (this.steps.get(capture.id)?.turn === turn) this.steps.delete(capture.id);
    }
  }

  /** The step a write of this capture is on, while it has not settled. */
  keepingStep(id: string): KeepingStep | undefined {
    return this.steps.get(id)?.step;
  }

  private async keep(capture: NewCapture, owner: string, at: (step: KeepingStep) => void): Promise<void> {
    const files: WaitingFile[] = await Promise.all(
      capture.files.map(async ({ id, file }) => ({
        id,
        commandId: uuidv7(),
        name: file.name,
        type: file.type,
        bytes: await bytesOf(file),
        landed: false,
        refused: null,
      })),
    );
    const entry: OutboxEntry = {
      // An email makes it an entry an older build leaves alone, since it would send the note without it.
      // A capture holding only files makes it one an older build leaves alone, since it would send it with no words (issue 2148).
      v: capture.appendTo
        ? ADDITION_ENTRY_VERSION
        : capture.follows
          ? EMAIL_ENTRY_VERSION
          : capture.message === '' && files.length > 0
            ? FILES_ONLY_ENTRY_VERSION
            : ENTRY_VERSION,
      id: capture.id,
      ...(capture.appendTo ? { appendTo: capture.appendTo } : {}),
      owner,
      commandId: uuidv7(),
      capturedAt: new Date().toISOString(),
      workspaceId: capture.workspaceId,
      decided: capture.decided,
      message: capture.message,
      ...(capture.priority ? { priority: capture.priority } : {}),
      ...(capture.dueDate ? { dueDate: capture.dueDate } : {}),
      // An addition is filed nowhere: the Item it goes on already is where it is.
      ...(!capture.appendTo && capture.panelIds && capture.panelIds.length > 0 ? { panelIds: [...capture.panelIds] } : {}),
      ...(!capture.appendTo && capture.parentId ? { parentId: capture.parentId } : {}),
      ...(!capture.appendTo && capture.category ? { category: capture.category } : {}),
      ...(!capture.appendTo && capture.started ? { started: true } : {}),
      ...(!capture.appendTo && capture.stageId ? { stageId: capture.stageId } : {}),
      ...(!capture.appendTo && capture.follows ? { follows: capture.follows } : {}),
      ...zoneNow(),
      files,
      landed: false,
      refused: null,
    };
    at('store');
    await this.deps.store.put(entry);
    // Stored is kept: drawing it, and sending it, are never waited for, so storage that stalls after the write cannot hold the box.
    void this.changedHere().catch(() => {});
    void this.send();
  }

  /**
   * Keeps a spoken note as its recording, before anything is sent, so nothing
   * from here on can lose it: not the page closing while it is transcribed,
   * nor no connection at all. Throws where it could not be kept, as `add`
   * does. Then sends, and answers once the first try at its words is over -
   * as soon as they are kept in the entry, not once the capture has landed.
   */
  async addRecorded(capture: NewRecordedCapture): Promise<Heard> {
    const owner = this.owner;
    if (owner === null) throw new Error('nobody is signed in to keep a capture for');
    const entry: OutboxEntry = {
      v: RECORDED_ENTRY_VERSION,
      id: capture.id,
      owner,
      commandId: uuidv7(),
      capturedAt: new Date().toISOString(),
      workspaceId: capture.workspaceId,
      decided: capture.decided,
      message: '',
      ...zoneNow(),
      files: [],
      recording: {
        type: capture.recording.type,
        bytes: await bytesOf(capture.recording),
        seconds: capture.seconds,
        transcribed: false,
        ...(capture.language ? { language: capture.language } : {}),
      },
      landed: false,
      refused: null,
    };
    await this.deps.store.put(entry);
    await this.changedHere();
    const heard = new Promise<Heard>((resolve) => this.hearing.set(entry.id, resolve));
    // A pass that never reached it - offline, or held up behind another capture - leaves it waiting.
    void this.send().then(() => this.told(entry.id, this.heardOf(entry.id)));
    return heard;
  }

  /** What is kept of a spoken note now, as its first try at its words would tell it. */
  private heardOf(id: string): Heard {
    const entry = this.entries.find((one) => one.id === id);
    if (!entry) return 'words';
    if (needsWords(entry)) return 'waiting';
    return entry.refused === NOTHING_HEARD ? 'nothing' : 'words';
  }

  private told(id: string, heard: Heard): void {
    const tell = this.hearing.get(id);
    if (!tell) return;
    this.hearing.delete(id);
    tell(heard);
  }

  /**
   * **Undo**: takes a capture back wherever it is ("Undo a capture back into
   * the box, in place of the Just captured list", issue 1104). Run under the
   * lock, so a send in flight has its answer before this looks: an entry still
   * unsent is deleted and nothing reaches the server (`unsent`); one that
   * landed, or has been forgotten since, is for the caller to dismiss (`sent`).
   * A send of this tab's that was in flight and got no answer may have landed
   * all the same (`maybe`): the entry goes, and the caller dismisses what it can.
   */
  async takeBack(id: string): Promise<'unsent' | 'sent' | 'maybe'> {
    const midSend = this.sending === id;
    return this.deps.lock(async () => {
      const entry = (await this.refresh()).find((one) => one.id === id);
      if (!entry) return 'sent';
      await this.deps.store.remove(id);
      await this.changedHere();
      if (entry.landed) return 'sent';
      return midSend ? 'maybe' : 'unsent';
    });
  }

  /** Deletes one entry - only ever after **Put back** has returned it to the box. */
  async remove(id: string): Promise<void> {
    await this.deps.store.remove(id);
    await this.changedHere();
  }

  /**
   * Deletes every entry of the signed-in person's: the explicit sign-out,
   * confirmed. Under the lock and from a fresh read, so a pass in flight cannot
   * write one back afterwards; what this tab and every other is sending is
   * aborted, so the sign-out does not wait on it.
   */
  async discardAll(): Promise<void> {
    const owner = this.owner;
    this.abortInFlight();
    this.deps.announce?.({ kind: 'discarding' });
    await this.deps.lock(async () => {
      const entries = await this.refresh();
      for (const entry of shownTo(entries, owner)) await this.deps.store.remove(entry.id);
    });
    await this.changedHere();
  }

  /**
   * Sends whatever is waiting. A call while a pass is running asks for one
   * more pass after it rather than a second sender, so what was captured in
   * the meantime is not left for the timer.
   */
  send(): Promise<void> {
    // Nothing starts while frozen; running again sends.
    if (this.away()) return this.running ?? Promise.resolve();
    if (this.running) {
      this.again = true;
      return this.running;
    }
    this.clearTimer();
    this.running = (async () => {
      let result: PassResult = 'clear';
      try {
        // Once more for what arrived during the pass - unless it could not get
        // through, when another try at once would only fail the same way.
        do {
          this.again = false;
          const asking = new AbortController();
          this.turnRequests.add(asking);
          try {
            result = await this.deps.lock(() => this.pass(), asking.signal);
          } finally {
            this.turnRequests.delete(asking);
          }
        } while (this.again && result !== 'waits');
      } catch {
        result = 'waits';
      } finally {
        this.running = null;
      }
      const cutShort = this.interrupted;
      this.interrupted = false;
      // Running again while the pass cut short by the freeze was still ending: its retry is now, not on the backoff.
      if (result === 'waits' && cutShort && this.again && !this.away()) void this.send();
      else if (result === 'waits' && this.owner !== null) this.tryAgainLater();
      else {
        this.wait = null;
        this.waitedOnAnAnswer = false;
      }
    })();
    return this.running;
  }

  /** Stops the timer, for a tab that is going away. */
  stop(): void {
    this.clearTimer();
  }

  private async pass(): Promise<PassResult> {
    const owner = this.owner;
    if (owner === null) return 'clear';
    // Read again inside the lock: another tab may have sent some of these.
    const due = toSend(await this.refresh(), owner);
    if (due.length === 0) return 'clear';
    if (!this.deps.online()) {
      this.waitedOnAnAnswer = false;
      return 'waits';
    }
    let result: PassResult = 'clear';
    let heldBack = false;
    for (const entry of due) {
      if (this.owner !== owner) return 'clear';
      // An addition goes behind the capture it adds to (issue 1640): asked of
      // what is stored now, so a capture that landed earlier in this pass lets
      // it go at once, and one still waiting keeps it waiting with it.
      if (waitsBehind(entry, this.entries)) {
        heldBack = true;
        continue;
      }
      // Once one recording's words could not be had though the server answered
      // - the account at its limit, the model down - the others wait too,
      // rather than each spending a request the limit counts.
      if (result === 'waits' && needsWords(entry)) {
        this.told(entry.id, 'waiting');
        continue;
      }
      const sent = await this.sendOne(entry);
      if (sent === 'waits') return 'waits';
      // Its words could not be had, though the server answered: the captures behind it still go.
      if (sent === 'skipped') result = 'waits';
    }
    return heldBack ? 'waits' : result;
  }

  private async sendOne(entry: OutboxEntry): Promise<EntryResult> {
    let current = entry;
    if (needsWords(current) && current.recording) {
      const { recording } = current;
      let words: string;
      try {
        const sound = new Blob([recording.bytes], { type: recording.type });
        words = await this.timed(
          (signal) => this.deps.sender.transcribe(sound, signal, languageOfRecording(recording)),
          transcribeTimeoutMs(recording.bytes.byteLength, this.noteTimeout()),
        );
      } catch (error) {
        const outcome = outcomeOf(error);
        if (outcome.waits) {
          this.waitedOnAnAnswer = outcome.answered;
          this.told(current.id, 'waiting');
          return outcome.answered ? 'skipped' : 'waits';
        }
        // A 400 is the Worker's "nothing was recorded": the same as words that came back empty.
        const empty = error instanceof CommandRefused && error.status === 400;
        await this.save({ ...current, refused: empty ? NOTHING_HEARD : outcome.reason });
        this.told(current.id, empty ? 'nothing' : 'waiting');
        return 'done';
      }
      const message = words.trim();
      if (!message) {
        await this.save({ ...current, refused: NOTHING_HEARD });
        this.told(current.id, 'nothing');
        return 'done';
      }
      // The words are kept before the capture is sent, so it is never transcribed twice.
      current = { ...current, message, recording: { ...recording, transcribed: true } };
      await this.save(current);
      this.told(current.id, 'words');
    }
    let at: string | undefined;
    if (!current.landed) {
      try {
        const kept = current;
        this.sending = current.id;
        try {
          at = (
            await this.timed(
              (signal) =>
                isAddition(kept)
                  ? this.deps.sender.append(additionPayload(kept), signal)
                  : this.deps.sender.capture(capturePayload(kept), signal),
              this.noteTimeout(),
            )
          )?.at;
        } finally {
          this.sending = null;
        }
      } catch (error) {
        const outcome = outcomeOf(error);
        if (outcome.waits) {
          this.waitedOnAnAnswer = outcome.answered;
          return 'waits';
        }
        await this.save({ ...current, refused: outcome.reason });
        return 'done';
      }
      current = { ...current, landed: true };
      await this.save(current);
      this.tell({ kind: 'note', entry: current, at });
    }
    for (const file of current.files) {
      if (file.landed || file.refused !== null) continue;
      let change: Partial<WaitingFile>;
      try {
        // An addition's files go on the Item it is added to.
        const itemId = itemOf(current);
        const workspaceId = current.workspaceId;
        await this.timed(
          (signal) =>
            this.deps.sender.upload({
              itemId,
              workspaceId,
              attachmentId: file.id,
              commandId: file.commandId,
              file: fileOf(file),
              signal,
            }),
          uploadTimeoutMs(file.bytes.byteLength, this.noteTimeout()),
        );
        change = { landed: true };
      } catch (error) {
        const outcome = outcomeOf(error);
        if (outcome.waits) {
          this.waitedOnAnAnswer = outcome.answered;
          return 'waits';
        }
        change = { refused: outcome.reason };
      }
      current = {
        ...current,
        files: current.files.map((one) => (one.id === file.id ? { ...one, ...change } : one)),
      };
      await this.save(current);
    }
    if (landedWhole(current)) {
      // Told before it is forgotten, so a list drawing both never draws it in
      // neither - here, and in any other tab with Capture open.
      this.tell({ kind: 'whole', entry: current, at });
      this.deps.announce?.({ kind: 'landed', entry: { ...current, files: [] }, at });
      await this.deps.store.remove(current.id);
      await this.changedHere();
    }
    return 'done';
  }

  private async save(entry: OutboxEntry): Promise<void> {
    await this.deps.store.put(entry);
    await this.changedHere();
  }

  private async changedHere(): Promise<void> {
    await this.refresh();
    this.deps.announce?.({ kind: 'changed' });
  }

  private noteTimeout(): number {
    return this.deps.timeoutMs ?? SEND_TIMEOUT_MS;
  }

  /** Runs one send, aborting it and giving up once it has taken `ms`. */
  private timed<T>(send: (signal: AbortSignal) => Promise<T>, ms: number): Promise<T> {
    // Frozen: not started, and kept waiting like one that timed out.
    if (this.away()) return Promise.reject(new TimedOut());
    const sending = new AbortController();
    let timer: ReturnType<typeof setTimeout> | undefined;
    const late = new Promise<never>((_, reject) => {
      const giveUp = () => {
        reject(new TimedOut());
        sending.abort();
      };
      this.inFlight.set(sending, giveUp);
      timer = setTimeout(giveUp, ms);
    });
    return Promise.race([send(sending.signal), late]).finally(() => {
      clearTimeout(timer);
      this.inFlight.delete(sending);
    });
  }

  private tryAgainLater(): void {
    this.clearTimer();
    // Frozen, nothing is timed, and the wait is not lengthened by it; running again sends.
    if (this.away()) return;
    this.wait = nextWait(this.wait);
    this.timer = setTimeout(() => {
      this.timer = null;
      void this.send();
    }, this.wait);
  }

  private clearTimer(): void {
    if (this.timer !== null) clearTimeout(this.timer);
    this.timer = null;
  }

  private show(): void {
    this.shown = shownTo(this.entries, this.owner);
    for (const listener of this.changed) listener();
  }

  private tell(landing: Landing): void {
    for (const listener of this.landings) listener(landing);
  }
}

/** A file's or a recording's bytes, through whichever reading this browser offers. */
function bytesOf(file: Blob): Promise<ArrayBuffer> {
  return typeof file.arrayBuffer === 'function' ? file.arrayBuffer() : new Response(file).arrayBuffer();
}

/** A waiting file as a `File` again, for the upload and for **Put back**. */
export function fileOf(file: WaitingFile): File {
  return new File([file.bytes], file.name, { type: file.type });
}

/**
 * Whether a send is worth trying: not while the person works offline (a capture
 * waits until Go online, offline.ts), and not where the browser says it is
 * offline.
 */
export function mayReachServer(): boolean {
  return !currentStanding().chosen && (typeof navigator === 'undefined' || navigator.onLine !== false);
}

/**
 * The app's one outbox, made on first use. Other tabs are told through a
 * broadcast channel when this one changes what is stored, so their *Just
 * captured* and count follow without waiting to be looked at again.
 */
let appWide: CaptureOutbox | null = null;

function theAppWideOutbox(): CaptureOutbox {
  if (appWide) return appWide;
  const channel =
    typeof BroadcastChannel === 'undefined' ? null : new BroadcastChannel('cockpit-capture-outbox');
  const outbox = new CaptureOutbox({
    store: browserOutboxStore(),
    sender: serverSender,
    lock: browserLock(),
    online: mayReachServer,
    frozen: pageIsFrozen,
    announce: (news) => channel?.postMessage(news),
  });
  channel?.addEventListener('message', (event: MessageEvent<OutboxNews>) => outbox.heard(event.data));
  appWide = outbox;
  return outbox;
}

const OutboxContext = createContext<CaptureOutbox | null>(null);

/** Supplies a different outbox to everything under it: a test's own. */
export const OutboxProvider = OutboxContext.Provider;

export function useOutbox(): CaptureOutbox {
  return useContext(OutboxContext) ?? theAppWideOutbox();
}

/** The signed-in person's captures still in the outbox, oldest first. */
export function useWaitingCaptures(): OutboxEntry[] {
  const outbox = useOutbox();
  return useSyncExternalStore(outbox.subscribe, outbox.getShown, outbox.getShown);
}

/**
 * Sends the outbox for as long as the shell is mounted, which is for as long
 * as somebody is signed in: on opening, on reconnecting, on the tab coming
 * back into view, after any other request of the app's succeeds, and on the
 * backoff timer between. A new capture starts a send itself (`add`).
 */
export function useSendingCaptures(owner: string | null): void {
  const outbox = useOutbox();
  const queryClient = useQueryClient();

  useEffect(() => {
    outbox.signedInAs(owner);
    return () => outbox.signedInAs(null);
  }, [outbox, owner]);

  // The Inbox draws what the outbox holds, ahead of any read ("Show a capture in
  // the Inbox the moment you make it", issue 1353); a change to it is drawn on
  // top (`changeQueue.ts`).
  useEffect(() => {
    // An addition is drawn on its Item's Details tab the same way (issue 1640).
    const draw = () =>
      changes.captures(outbox.getShown().filter((entry) => drawnBeforeItLands(entry) || showsOnItsItem(entry)).map(keptPayload));
    draw();
    const stop = outbox.subscribe(draw);
    return () => {
      stop();
      changes.captures([]);
    };
  }, [outbox]);

  useEffect(() => {
    const kick = () => void outbox.send();
    // About to be frozen or discarded: let go of the turn to send; send again once running (or shown).
    const stopWatching = onPage((frozen) => (frozen ? outbox.freeze() : kick()));
    // Something of the app's own got through, so the connection is back
    // whatever the browser said - the lie-fi case. Not after the server
    // itself answered and asked for patience, which the backoff waits out. A
    // capture's own landing re-reads the snapshot and arrives here too, which
    // is harmless: nothing is then waiting.
    const succeeded = (event: { type: string; action?: { type: string; manual?: boolean } }) => {
      if (event.type !== 'updated' || event.action?.type !== 'success' || event.action.manual) return;
      if (outbox.sendsOnAnotherSuccess()) kick();
    };
    window.addEventListener('online', kick);
    // Go online lets the outbox send.
    const wasChosen = { now: currentStanding().chosen };
    const goneOnline = onStandingChange(() => {
      const chosen = currentStanding().chosen;
      if (wasChosen.now && !chosen) kick();
      wasChosen.now = chosen;
    });
    const fromQueries = queryClient.getQueryCache().subscribe(succeeded);
    const fromChanges = queryClient.getMutationCache().subscribe(succeeded);
    // What a landed capture changes is read once per tab, the way an announcement
    // of it is (`readForAnnouncement`): every workspace for one left undecided.
    // Told twice - the note, then the whole - it is read for the first time only.
    const landed = outbox.onLanding(({ entry, at }) => {
      if (!changes.landed(keptPayload(entry), at)) return;
      readForAnnouncement(queryClient, {
        type: 'snapshot_invalidated',
        workspaceId: entry.decided ? entry.workspaceId : ACCOUNT_WIDE,
        ...(at ? { at } : {}),
      });
    });
    return () => {
      window.removeEventListener('online', kick);
      goneOnline();
      stopWatching();
      fromQueries();
      fromChanges();
      landed();
      outbox.stop();
    };
  }, [outbox, queryClient]);
}
