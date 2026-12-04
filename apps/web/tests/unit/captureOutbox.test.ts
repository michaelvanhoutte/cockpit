import { describe, expect, it } from 'vitest';
import { CommandRefused } from '../../src/api/client';
import {
  ADDITION_ENTRY_VERSION,
  EMAIL_ENTRY_VERSION,
  ENTRY_VERSION,
  FILES_ONLY_ENTRY_VERSION,
  NOTHING_HEARD,
  RECORDED_ENTRY_VERSION,
  TimedOut,
  capturePayload,
  itemOf,
  keptPayload,
  needsWords,
  nextWait,
  outcomeOf,
  readEntry,
  showsInTheInbox,
  drawnBeforeItLands,
  showsOnItsItem,
  stateOf,
  toSend,
  transcribeTimeoutMs,
  uploadTimeoutMs,
  waitsBehind,
  whatGoesBack,
  type OutboxEntry,
  type WaitingFile,
} from '../../src/captureOutbox';

/**
 * L1: which waiting capture goes next, what an answer means for it, and how
 * long to wait before trying again are calculations. The sending itself -
 * when it happens and what it leaves stored - is
 * tests/unit/captureOutboxSender.test.tsx, and the form drawing it is
 * tests/unit/components/CaptureNote.test.tsx.
 */

/** The email a capture follows, as an entry keeps it. */
const AN_EMAIL = {
  sourceAccountId: 'src-gmail',
  conversationId: 'thread-1',
  link: 'https://mail.google.com/mail/#all/thread-1',
  byYou: true,
  person: 'Marc Lambrecht',
  at: '2026-10-08T09:15:00.000Z',
  excerpt: 'Attached is the quote.',
  subject: 'Quote for the kitchen renovation',
};

function anEntry(over: Partial<OutboxEntry> = {}): OutboxEntry {
  return {
    v: 1,
    id: 'item-1',
    owner: 'user-ada',
    commandId: 'command-1',
    capturedAt: '2026-10-01T08:00:00.000Z',
    workspaceId: 'ws-work',
    decided: true,
    message: 'Ring the plumber',
    typeId: 'type-task',
    files: [],
    landed: false,
    refused: null,
    ...over,
  };
}

/** A note spoken in the Car view, kept as its recording until it is transcribed. */
function aSpokenEntry(over: Partial<OutboxEntry> = {}): OutboxEntry {
  return anEntry({
    v: 2,
    message: '',
    recording: { type: 'audio/webm', bytes: new ArrayBuffer(5), seconds: 3, transcribed: false },
    ...over,
  });
}

/** A note added to `item-1` with **Add to this** (issue 1640). */
function anAddition(over: Partial<OutboxEntry> = {}): OutboxEntry {
  const { typeId: _none, ...typed } = anEntry({
    v: 3,
    id: 'addition-1',
    appendTo: 'item-1',
    commandId: 'command-2',
    capturedAt: '2026-10-01T08:05:00.000Z',
    message: 'about the boiler',
    ...over,
  });
  return typed;
}

function aFile(over: Partial<WaitingFile> = {}): WaitingFile {
  return {
    id: 'file-1',
    commandId: 'command-file-1',
    name: 'receipt.png',
    type: 'image/png',
    bytes: new ArrayBuffer(2),
    landed: false,
    refused: null,
    ...over,
  };
}

describe('Offline', () => {
  describe('a waiting capture goes out oldest first, and only for whoever captured it', () => {
    it.each([
      {
        situation: 'three waiting, kept out of order',
        entries: [
          anEntry({ id: 'c', capturedAt: '2026-10-01T08:03:00.000Z' }),
          anEntry({ id: 'a', capturedAt: '2026-10-01T08:01:00.000Z' }),
          anEntry({ id: 'b', capturedAt: '2026-10-01T08:02:00.000Z' }),
        ],
        goes: ['a', 'b', 'c'],
      },
      {
        situation: 'one captured by somebody else on this browser',
        entries: [anEntry({ id: 'mine' }), anEntry({ id: 'theirs', owner: 'user-bob' })],
        goes: ['mine'],
      },
      {
        situation: 'one the server refused',
        entries: [anEntry({ id: 'refused', refused: 'workspace ws-work not found' }), anEntry({ id: 'next' })],
        goes: ['next'],
      },
      {
        situation: 'a note that landed with a file still to go',
        entries: [anEntry({ landed: true, files: [aFile({ landed: true }), aFile({ id: 'file-2' })] })],
        goes: ['item-1'],
      },
      {
        situation: 'a note that landed whose only file was refused',
        entries: [anEntry({ landed: true, files: [aFile({ refused: 'too big' })] })],
        goes: [],
      },
      {
        situation: 'a note that landed whole but was never cleared',
        entries: [anEntry({ landed: true, files: [aFile({ landed: true })] }), anEntry({ id: 'bare', landed: true })],
        goes: ['bare', 'item-1'],
      },
    ])('$situation', ({ entries, goes }) => {
      expect(toSend(entries, 'user-ada').map((entry) => entry.id)).toEqual(goes);
    });

    it('sends nothing while nobody is signed in', () => {
      expect(toSend([anEntry()], null)).toEqual([]);
    });
  });

  describe('a waiting capture this version cannot read is left alone', () => {
    it.each([
      { situation: 'written by a later version', raw: { ...anEntry(), v: 6 } },
      { situation: 'holding only files, with no files', raw: { ...anEntry({ message: '' }), v: 5 } },
      { situation: 'following an email, without the email', raw: { ...anEntry(), v: 4 } },
      { situation: 'missing whose it is', raw: { ...anEntry(), owner: undefined } },
      { situation: 'not a capture at all', raw: 'a string' },
      { situation: 'spoken, with its recording missing', raw: { ...anEntry(), v: 2, message: '' } },
      { situation: 'added to an Item, without the Item it is added to', raw: { ...anEntry(), v: 3 } },
    ])('$situation', ({ raw }) => {
      expect(readEntry(raw)).toBeNull();
    });

    it.each([
      { situation: 'not a list', addresses: 'anna@example.com' },
      { situation: 'with something that is no address', addresses: ['anna'] },
    ])('drops the addresses of a followed email kept $situation, so the server does not refuse the capture', ({ addresses }) => {
      const kept = readEntry({ ...anEntry({ v: 4, follows: AN_EMAIL }), follows: { ...AN_EMAIL, addresses } }) as OutboxEntry;

      expect(kept.follows).toEqual(AN_EMAIL);
    });

    it('keeps the addresses of a followed email the command would take once cleaned: lower-case, once each, at most 50', () => {
      const many = Array.from({ length: 60 }, (_, n) => `p${n}@example.com`);
      const kept = readEntry({ ...anEntry({ v: 4, follows: AN_EMAIL }), follows: { ...AN_EMAIL, addresses: ['Anna@Example.com', 'anna@example.com', ...many] } }) as OutboxEntry;

      expect(kept.follows!.addresses).toEqual(['anna@example.com', ...many.slice(0, 49)]);
    });

    it.each([
      { situation: 'typed', entry: anEntry() },
      { situation: 'spoken, waiting for its words', entry: aSpokenEntry() },
      { situation: 'added to an Item', entry: anAddition() },
      { situation: 'following an email', entry: anEntry({ v: 4, follows: AN_EMAIL }) },
      { situation: 'holding only files', entry: anEntry({ v: 5, message: '', files: [aFile()] }) },
    ])('reads one written by this version: $situation', ({ entry }) => {
      expect(readEntry(entry)).toEqual(entry);
    });
  });

  describe('a spoken note is sent to be transcribed only until its words are kept', () => {
    it.each([
      { situation: 'typed', entry: anEntry(), sent: false },
      { situation: 'spoken, waiting for its words', entry: aSpokenEntry(), sent: true },
      {
        situation: 'spoken, its words kept',
        entry: aSpokenEntry({ message: 'Ring the plumber', recording: { ...aSpokenEntry().recording!, transcribed: true } }),
        sent: false,
      },
    ])('$situation', ({ entry, sent }) => {
      expect(needsWords(entry)).toBe(sent);
    });
  });

  describe('a capture keeps waiting unless the server refuses it, and then says why', () => {
    it.each([
      { situation: 'no connection', error: new TypeError('Failed to fetch'), waits: true, answered: false },
      { situation: 'the send timed out', error: new TimedOut(), waits: true, answered: false },
      {
        situation: 'a server error',
        error: new CommandRefused(503, 'capture_item failed: 503'),
        waits: true,
        answered: true,
      },
      { situation: 'the sign-in expired', error: new CommandRefused(401, 'not signed in'), waits: true, answered: true },
      { situation: 'the request took too long', error: new CommandRefused(408, 'timeout'), waits: true, answered: true },
      { situation: 'too many at once', error: new CommandRefused(429, 'slow down'), waits: true, answered: true },
      {
        situation: 'its workspace is gone',
        error: new CommandRefused(404, 'workspace ws-work not found'),
        waits: false,
        answered: true,
      },
      {
        situation: 'it is not a valid capture',
        error: new CommandRefused(400, 'message is empty'),
        waits: false,
        answered: true,
      },
    ])('$situation', ({ error, waits, answered }) => {
      const outcome = outcomeOf(error);
      expect(outcome.waits).toBe(waits);
      if (outcome.waits) expect(outcome.answered).toBe(answered);
      else expect(outcome.reason).toBe(error.message);
    });
  });

  describe('with no answer at all, a waiting capture is tried again after 30s, doubling to a minute', () => {
    it('waits 30s, then a minute, and never longer', () => {
      const first = nextWait(null);
      const second = nextWait(first);
      const third = nextWait(second);
      expect([first, second, third]).toEqual([30_000, 60_000, 60_000]);
    });
  });

  describe('a recording is given a minute to be transcribed, and longer the bigger it is', () => {
    it.each([
      { situation: 'a few seconds of speech', bytes: 40 * 1024, ms: 61_000 },
      { situation: 'five minutes of speech', bytes: 2.4 * 1024 * 1024, ms: 60_000 + 25_000 },
    ])('$situation', ({ bytes, ms }) => {
      expect(transcribeTimeoutMs(bytes)).toBe(ms);
    });
  });

  describe('a file is given longer to upload the bigger it is, so a slow upload can finish', () => {
    it.each([
      { situation: 'an empty file', bytes: 0, ms: 15_000 },
      { situation: 'a small photo', bytes: 50 * 1024, ms: 16_000 },
      { situation: 'exactly 100KB', bytes: 100 * 1024, ms: 16_000 },
      { situation: 'a 2MB photo', bytes: 2 * 1024 * 1024, ms: 15_000 + 21_000 },
      { situation: 'a 25MB clip', bytes: 25 * 1024 * 1024, ms: 15_000 + 256_000 },
    ])('$situation', ({ bytes, ms }) => {
      expect(uploadTimeoutMs(bytes)).toBe(ms);
    });
  });

  describe('a capture sent late still says when it was captured', () => {
    it('carries the time Capture was pressed, and the same ids every time it is sent', () => {
      const entry = anEntry({ decided: false });
      expect(capturePayload(entry)).toEqual({
        commandId: 'command-1',
        issuedAt: '2026-10-01T08:00:00.000Z',
        workspaceId: 'ws-work',
        itemId: 'item-1',
        message: 'Ring the plumber',
        typeId: 'type-task',
        workspaceDecided: false,
      });
      expect(capturePayload(entry)).toEqual(capturePayload(entry));
    });

    it('carries the priority and due date the form had, and leaves them out of an entry without', () => {
      expect(capturePayload(anEntry({ priority: 'high', dueDate: '2026-10-09' }))).toMatchObject({
        priority: 'high',
        dueDate: '2026-10-09',
      });
      expect(capturePayload(anEntry())).not.toHaveProperty('priority');
      expect(capturePayload(anEntry())).not.toHaveProperty('dueDate');
    });

    it('carries the Panels it is filed on, and none for an entry kept before captures could name any', () => {
      expect(capturePayload(anEntry({ panelIds: ['panel-1', 'panel-2'] }))).toMatchObject({
        panelIds: ['panel-1', 'panel-2'],
      });
      expect(capturePayload(anEntry())).not.toHaveProperty('panelIds');
      expect(capturePayload(anEntry({ panelIds: [] }))).not.toHaveProperty('panelIds');
    });

    it('carries the time zone it was captured in, and none for an entry kept before captures carried one', () => {
      expect(capturePayload(anEntry({ timeZone: 'Europe/Brussels' }))).toMatchObject({ timeZone: 'Europe/Brussels' });
      expect(capturePayload(anEntry())).not.toHaveProperty('timeZone');
    });
  });

  describe('a note added to an Item goes behind the capture it adds to, onto that Item, and is no row of its own', () => {
    it.each([
      { situation: 'its capture still waiting', capture: anEntry(), waits: true },
      { situation: 'its capture landed, a file still to go', capture: anEntry({ landed: true, files: [aFile()] }), waits: false },
      { situation: 'its capture refused, so it goes to be refused in turn', capture: anEntry({ refused: 'gone' }), waits: false },
      { situation: 'its capture long gone from the outbox', capture: anEntry({ id: 'item-other' }), waits: false },
    ])('$situation', ({ capture, waits }) => {
      expect(waitsBehind(anAddition(), [capture, anAddition()])).toBe(waits);
    });

    it('never holds back a capture of its own', () => {
      expect(waitsBehind(anEntry({ id: 'item-2' }), [anEntry(), anEntry({ id: 'item-2' })])).toBe(false);
    });

    it('is sent as an addition to its Item, with the time Capture was pressed and the same ids every time', () => {
      const entry = anAddition({ priority: 'high' });
      expect(keptPayload(entry)).toEqual({
        commandId: 'command-2',
        issuedAt: '2026-10-01T08:05:00.000Z',
        workspaceId: 'ws-work',
        itemId: 'item-1',
        additionId: 'addition-1',
        message: 'about the boiler',
        priority: 'high',
      });
      expect(keptPayload(anAddition())).not.toHaveProperty('dueDate');
      expect(itemOf(entry)).toBe('item-1');
    });

    it('is drawn on its Item, never as an Inbox row', () => {
      expect([showsInTheInbox(anAddition()), showsOnItsItem(anAddition())]).toEqual([false, true]);
      expect(showsOnItsItem(anAddition({ refused: 'gone' }))).toBe(false);
    });
  });

  describe('a capture holding only files is drawn titled by its first file, and sent naming its files', () => {
    const SCREENSHOT = aFile({ id: 'file-1', name: 'Screenshot_20261203-142210.png' });
    const wordless = (over: Partial<OutboxEntry> = {}) => anEntry({ v: 5, message: '', files: [SCREENSHOT], ...over });

    it('is drawn in the Inbox while it waits, as a spoken note with no words yet is not', () => {
      expect(showsInTheInbox(wordless())).toBe(true);
      expect(drawnBeforeItLands(wordless())).toBe(true);
      expect(showsInTheInbox(aSpokenEntry())).toBe(false);
      expect(drawnBeforeItLands(aSpokenEntry())).toBe(false);
    });

    it('is not drawn once the server has refused it, nor when there is nothing in it', () => {
      expect(showsInTheInbox(wordless({ refused: 'a capture holds words or files' }))).toBe(false);
      expect(showsInTheInbox(anEntry({ message: '', files: [] }))).toBe(false);
    });

    it('names each file with its id, name and type, in the order they are uploaded', () => {
      const second = aFile({ id: 'file-2', name: 'contract.pdf', type: 'application/pdf' });

      const payload = capturePayload(wordless({ files: [SCREENSHOT, second] }));

      expect(payload.message).toBe('');
      expect(payload.files).toEqual([
        { id: 'file-1', name: 'Screenshot_20261203-142210.png', type: 'image/png' },
        { id: 'file-2', name: 'contract.pdf', type: 'application/pdf' },
      ]);
    });

    it('names the same files whether or not some have landed, so a resend is the same capture', () => {
      const landed = wordless({ files: [{ ...SCREENSHOT, landed: true }] });

      expect(capturePayload(landed)).toEqual(capturePayload(wordless()));
    });

    it('names no files on a capture that carries none', () => {
      expect(capturePayload(anEntry())).not.toHaveProperty('files');
    });

    it('is a version the one before it does not read, so it leaves the entry in the outbox rather than sending it with no words', () => {
      expect([ENTRY_VERSION, RECORDED_ENTRY_VERSION, ADDITION_ENTRY_VERSION, EMAIL_ENTRY_VERSION]).not.toContain(FILES_ONLY_ENTRY_VERSION);
    });
  });

  describe('a note that follows an email is sent with it, and only by a build that reads it', () => {
    it('sends the email as the command carries it, its subject left on the screen', () => {
      const { subject: _subject, ...sent } = AN_EMAIL;

      expect(capturePayload(anEntry({ v: 4, follows: AN_EMAIL })).follows).toEqual(sent);
    });

    it('sends no email on an entry without one', () => {
      expect(capturePayload(anEntry())).not.toHaveProperty('follows');
    });

    it('is a version the one before it does not read, so it leaves the entry in the outbox rather than sending the note without its email', () => {
      // The versions the build before it reads (issue 2075); anything else it leaves alone, never deleted.
      expect([ENTRY_VERSION, RECORDED_ENTRY_VERSION, ADDITION_ENTRY_VERSION]).not.toContain(EMAIL_ENTRY_VERSION);
    });
  });

  describe('a waiting capture says where it stands, and what putting it back returns', () => {
    it.each([
      { situation: 'not landed yet', entry: anEntry(), reads: { waiting: true } },
      {
        situation: 'landed, a file still to go',
        entry: anEntry({ landed: true, files: [aFile()] }),
        reads: { waiting: true },
      },
      { situation: 'landed whole, not yet cleared', entry: anEntry({ landed: true }), reads: { waiting: true } },
      {
        situation: 'refused',
        entry: anEntry({ refused: 'workspace ws-work not found' }),
        reads: { waiting: false, notSent: 'workspace ws-work not found' },
      },
      {
        situation: 'landed, a file refused',
        entry: anEntry({ landed: true, files: [aFile({ landed: true }), aFile({ id: 'f2', refused: '"b.pdf" is too big.' })] }),
        reads: { waiting: false, notSent: '"b.pdf" is too big.' },
      },
    ])('$situation', ({ entry, reads }) => {
      expect(stateOf(entry)).toEqual(reads);
    });

    it.each([
      {
        situation: 'a refused note returns with every file',
        entry: anEntry({ refused: 'gone', files: [aFile(), aFile({ id: 'f2' })] }),
        message: 'Ring the plumber',
        files: ['file-1', 'f2'],
      },
      {
        situation: 'a landed note returns only its refused file',
        entry: anEntry({ landed: true, files: [aFile({ landed: true }), aFile({ id: 'f2', refused: 'too big' })] }),
        message: null,
        files: ['f2'],
      },
      {
        situation: 'a spoken note refused before its words came back returns its recording, not an empty note',
        entry: aSpokenEntry({ refused: 'The recording could not be transcribed (415).' }),
        message: null,
        files: [],
        recording: true,
      },
      {
        situation: 'a spoken note that held nothing returns nothing',
        entry: aSpokenEntry({ refused: NOTHING_HEARD }),
        message: null,
        files: [],
      },
      {
        situation: 'a refused addition returns its note and its files',
        entry: anAddition({ refused: 'gone', files: [aFile()] }),
        message: 'about the boiler',
        files: ['file-1'],
      },
      {
        situation: 'a spoken note refused once its words were kept returns the words, not the recording',
        entry: aSpokenEntry({
          message: 'Ring the plumber',
          recording: { type: 'audio/webm', bytes: new ArrayBuffer(5), seconds: 3, transcribed: true },
          refused: 'workspace ws-work not found',
        }),
        message: 'Ring the plumber',
        files: [],
      },
    ])('$situation', ({ entry, message, files, recording = false }) => {
      const back = whatGoesBack(entry);
      expect(back.message).toBe(message);
      expect(back.files.map((file) => file.id)).toEqual(files);
      expect(back.recording !== null).toBe(recording);
    });
  });
});

describe('Panels', () => {
  describe('a note kept inside an Item, or under a heading, is sent with where it goes and drawn there while it waits', () => {
    it('is sent with its parent, category and column status exactly as kept, and with none of them when it kept none', () => {
      const kept = anEntry({ parentId: 'item-parent', category: 'Natuur', started: true, stageId: 'stage-1' });

      expect(capturePayload(kept)).toMatchObject({ parentId: 'item-parent', category: 'Natuur', started: true, stageId: 'stage-1' });
      expect(capturePayload(anEntry())).not.toHaveProperty('parentId');
      expect(capturePayload(anEntry())).not.toHaveProperty('category');
      expect(capturePayload(anEntry())).not.toHaveProperty('started');
    });

    it.each([
      { situation: 'an Inbox note', entry: anEntry(), drawn: true },
      { situation: 'a note kept inside an Item', entry: anEntry({ parentId: 'item-parent' }), drawn: true },
      { situation: 'a note kept under a heading, filed on its Panel', entry: anEntry({ panelIds: ['p-1'], category: 'Natuur' }), drawn: true },
      { situation: 'a note filed on a Panel with no heading, which arrives with the next read as before', entry: anEntry({ panelIds: ['p-1'] }), drawn: false },
      { situation: 'a note the server refused', entry: anEntry({ parentId: 'item-parent', refused: 'gone' }), drawn: false },
      { situation: 'an addition to an Item', entry: anAddition({ parentId: 'item-parent' }), drawn: false },
    ])('draws $situation: $drawn', ({ entry, drawn }) => {
      expect(drawnBeforeItLands(entry)).toBe(drawn);
    });
  });
});
