import { describe, expect, it } from 'vitest';
import { noteAsRead, readPlace, readProposal } from '../../../src/ai/note-texts.js';

/**
 * L1: reading an answer back is a pure decision over a string, so every way an
 * answer can be unusable is provable here with no model in the room. What is
 * *done* about it - the Item keeping the mechanical title capture wrote - is
 * one level up, in apps/api/tests/integration/http/note-cleanup.test.ts.
 *
 * The answers below are the shapes a model can really produce, not invented
 * ones: text that is not JSON at all, a field left out, and a title handed
 * back unshortened, which is the failure that decided the model this runs on.
 */

const usable = JSON.stringify({
  language: 'English',
  title: 'Ask Novy about the Part 11 audit trail',
  message: 'A question about the Part 11 audit trail for the validation protocol.',
  readings: [],
});

describe('Capture', () => {
  describe('a reading Cockpit cannot use is thrown away rather than tidied up', () => {
    const tooLongForATitle = 'x'.repeat(201);

    it.each([
      { situation: 'the answer carried no text at all', answer: undefined },
      { situation: 'the answer was prose rather than an answer', answer: 'Here is a title for you.' },
      { situation: 'the answer was JSON but not an answer', answer: '{"headline":"Novy"}' },
      {
        situation: 'the language was not named',
        answer: JSON.stringify({ title: 'Novy', message: 'Ring Novy.' }),
      },
      {
        situation: 'the title was the whole note handed back',
        answer: JSON.stringify({ language: 'English', title: tooLongForATitle, message: 'Ring Novy.' }),
      },
      {
        situation: 'the title ran over two lines',
        answer: JSON.stringify({ language: 'English', title: 'Novy\ncall', message: 'Ring Novy.' }),
      },
      {
        situation: 'the title said nothing',
        answer: JSON.stringify({ language: 'English', title: '   ', message: 'Ring Novy.' }),
      },
      {
        situation: 'the message said nothing',
        answer: JSON.stringify({ language: 'English', title: 'Novy', message: '' }),
      },
    ])('says why it was thrown away when $situation', ({ answer }) => {
      const read = readProposal(answer);

      expect(read).not.toHaveProperty('proposal');
      // The reason is the only place the difference between these is visible,
      // every one of them leaving the Item exactly as capture wrote it.
      expect('discarded' in read && read.discarded.length > 0).toBe(true);
    });

    it('keeps a usable reading exactly as it came, including the language it named', () => {
      expect(readProposal(usable)).toEqual({
        proposal: {
          language: 'English',
          title: 'Ask Novy about the Part 11 audit trail',
          message: 'A question about the Part 11 audit trail for the validation protocol.',
          readings: [],
          priority: null,
          dueDate: null,
          place: null,
          nextAction: null,
          chat: null,
        },
      });
    });

    /**
     * A title of exactly the cap is usable and one character more is not, which
     * is the boundary the whole check turns on - and it is the same cap the
     * Item's own form enforces, so a reading Cockpit accepts is one a person
     * could have typed.
     */
    it('accepts a title as long as the form allows and refuses one longer', () => {
      const atTheCap = 'x'.repeat(200);

      expect(
        readProposal(
          JSON.stringify({ language: 'Dutch', title: atTheCap, message: 'Bellen.', readings: [] }),
        ),
      ).toHaveProperty('proposal');
      expect(
        readProposal(
          JSON.stringify({ language: 'Dutch', title: `${atTheCap}x`, message: 'Bellen.', readings: [] }),
        ),
      ).not.toHaveProperty('proposal');
    });
  });

  /**
   * "Offer the other readings when a captured note says two things" (issue
   * 297): each one stands or falls on its own, and the count offered is
   * whatever survives - never repaired up or down to a fixed number.
   */
  describe('a reading that would not fit the two boxes it would land in is dropped, not the whole answer', () => {
    const answer = (readings: unknown[]) =>
      JSON.stringify({
        language: 'English',
        title: 'Call Jan',
        message: 'Ring Jan.',
        readings,
      });

    it('keeps a reading whose title and meaning are both usable, message included', () => {
      const read = readProposal(
        answer([{ title: 'Call in January', message: '', meaning: "'jan' is short for January" }]),
      );

      expect(read).toEqual({
        proposal: {
          language: 'English',
          title: 'Call Jan',
          message: 'Ring Jan.',
          readings: [
            { title: 'Call in January', message: '', meaning: "'jan' is short for January" },
          ],
          priority: null,
          dueDate: null,
          place: null,
          nextAction: null,
          chat: null,
        },
      });
    });

    it.each([
      {
        situation: 'its title is the note handed back unshortened',
        reading: { title: 'x'.repeat(201), message: '', meaning: 'too long to name the note' },
      },
      {
        situation: 'its title runs over two lines',
        reading: { title: 'Call\nJan', message: '', meaning: 'broken over two lines' },
      },
      {
        situation: 'it says nothing about what it means',
        reading: { title: 'Call in January', message: '', meaning: '' },
      },
    ])('drops a reading where $situation, keeping the rest', ({ reading }) => {
      const usable = { title: 'Call Jan (person)', message: '', meaning: "'jan' is a person's name" };

      const read = readProposal(answer([reading, usable]));

      expect('proposal' in read && read.proposal.readings).toEqual([usable]);
    });

    it('reports none where the model found only the one reading', () => {
      const read = readProposal(answer([]));

      expect('proposal' in read && read.proposal.readings).toEqual([]);
    });

    /**
     * The rarer ask riding on this call must not make the one it is already
     * relied on fragile. Checked as "no readings field at all" and "readings
     * is not even an array" - the two shapes a `readings` gone wrong could
     * actually take - rather than only the well-formed empty list above.
     */
    it.each([
      {
        situation: 'the field was left out entirely',
        answer: JSON.stringify({ language: 'English', title: 'Call Jan', message: 'Ring Jan.' }),
      },
      {
        situation: 'the field was not an array',
        answer: JSON.stringify({
          language: 'English',
          title: 'Call Jan',
          message: 'Ring Jan.',
          readings: 'none',
        }),
      },
    ])('still cleans up the note when $situation', ({ answer: malformed }) => {
      const read = readProposal(malformed);

      expect(read).toEqual({
        proposal: {
          language: 'English',
          title: 'Call Jan',
          message: 'Ring Jan.',
          readings: [],
          priority: null,
          dueDate: null,
          place: null,
          nextAction: null,
          chat: null,
        },
      });
    });
  });

  /**
   * "Read a priority you say when you capture" (issue 1076): read on its own,
   * so a priority Cockpit cannot use costs the note nothing.
   */
  describe('a priority the note states is read only as one Cockpit has, and never costs the note its texts', () => {
    it.each([
      { situation: 'the note stated a high priority', priority: 'high', expected: 'high' },
      { situation: 'the note stated a low priority', priority: 'low', expected: 'low' },
      { situation: 'the note stated none', priority: undefined, expected: null },
      { situation: 'the answer named a priority Cockpit does not have', priority: 'urgent', expected: null },
      { situation: 'the answer gave a priority that is not a word', priority: 3, expected: null },
    ])('when $situation', ({ priority, expected }) => {
      const read = readProposal(JSON.stringify({ ...JSON.parse(usable), ...(priority === undefined ? {} : { priority }) }));

      expect('proposal' in read && read.proposal.priority).toBe(expected);
      expect('proposal' in read && read.proposal.title).toBe('Ask Novy about the Part 11 audit trail');
    });
  });
  /**
   * "Read a due date you say when you capture, on your own calendar" (issue
   * 1077): read on its own, like the priority, and only as a calendar day.
   */
  describe('a due date the note states is read only as a calendar day, and never costs the note its texts', () => {
    it.each([
      { situation: 'the answer gave a day', dueDate: '2026-10-16', expected: '2026-10-16' },
      { situation: 'the answer gave none', dueDate: undefined, expected: null },
      { situation: 'the answer gave a weekday rather than a day', dueDate: 'Friday', expected: null },
      { situation: 'the answer gave a time as well', dueDate: '2026-10-16T15:00:00Z', expected: null },
      { situation: 'the answer gave a day that does not exist', dueDate: '2026-02-30', expected: null },
    ])('when $situation', ({ dueDate, expected }) => {
      const read = readProposal(JSON.stringify({ ...JSON.parse(usable), ...(dueDate === undefined ? {} : { dueDate }) }));

      expect('proposal' in read && read.proposal.dueDate).toBe(expected);
      expect('proposal' in read && read.proposal.title).toBe('Ask Novy about the Part 11 audit trail');
    });
  });

  /** "Item Next action: a captured note's next step stays buried in its text" (issue 1791): read on its own, like the place, and never cut to fit. */
  describe('a next step the note states is read as one the Item can hold, and never costs the note its texts', () => {
    it.each([
      { situation: 'the answer gave none', nextAction: undefined, expected: null },
      { situation: 'the answer gave a blank one', nextAction: '   ', expected: null },
      { situation: 'the answer gave exactly 200 characters', nextAction: 'x'.repeat(200), expected: 'x'.repeat(200) },
      { situation: 'the answer gave 201 characters', nextAction: 'x'.repeat(201), expected: null },
      { situation: 'the answer gave something that is not text', nextAction: 7, expected: null },
      { situation: 'the answer gave one with spaces around it', nextAction: ' Confirm 4 Feb to Steven ', expected: 'Confirm 4 Feb to Steven' },
    ])('when $situation', ({ nextAction, expected }) => {
      const read = readProposal(JSON.stringify({ ...JSON.parse(usable), ...(nextAction === undefined ? {} : { nextAction }) }));

      expect('proposal' in read && read.proposal.nextAction).toBe(expected);
      expect('proposal' in read && read.proposal.title).toBe('Ask Novy about the Part 11 audit trail');
      expect('proposal' in read && read.proposal.message).toBe('A question about the Part 11 audit trail for the validation protocol.');
    });
  });

  /** "File a capture on the panels you name, read from the spoken path" (issue 1116): the place words are read on their own, as words, whose meaning is a second call's. */
  describe('the words saying where a note goes are read as words, and never cost the note its texts', () => {
    it.each([
      { situation: 'the answer gave some', place: ' Day to day, admin and money ', expected: 'Day to day, admin and money' },
      { situation: 'the answer gave none', place: undefined, expected: null },
      { situation: 'the answer gave empty words', place: '  ', expected: null },
      { situation: 'the answer gave something that is not words', place: 7, expected: null },
    ])('when $situation', ({ place, expected }) => {
      const read = readProposal(JSON.stringify({ ...JSON.parse(usable), ...(place === undefined ? {} : { place }) }));

      expect('proposal' in read && read.proposal.place).toBe(expected);
      expect('proposal' in read && read.proposal.title).toBe('Ask Novy about the Part 11 audit trail');
    });
  });

  /** The names a note's place words mean, read back from the second call (issue 1116): anything that is not an answer files nothing. */
  describe('the places a note names are read back as names, and an answer that is not one files nothing', () => {
    it.each([
      {
        situation: 'a workspace, a dashboard and two panels',
        raw: JSON.stringify({ workspace: 'Home', dashboard: ' Day to day ', panels: ['Admin & money', 'This week'] }),
        expected: { named: { workspace: 'Home', dashboard: 'Day to day', panels: ['Admin & money', 'This week'] } },
      },
      {
        situation: 'empty names, which name nothing',
        raw: JSON.stringify({ workspace: '', dashboard: '', panels: ['', ' '] }),
        expected: { named: { workspace: null, dashboard: null, panels: [] } },
      },
      { situation: 'prose', raw: 'Admin & money', expected: { discarded: 'the answer was not JSON' } },
      { situation: 'JSON that is not a place', raw: '{"panel":"Admin & money"}', expected: { discarded: 'the answer was not a place' } },
      { situation: 'no text at all', raw: undefined, expected: { discarded: 'the answer carried no text' } },
    ])('reads $situation', ({ raw, expected }) => {
      expect(readPlace(raw)).toEqual(expected);
    });
  });
});

describe('Capture', () => {
  /**
   * "Capture: a captured chat screenshot is never seen by the reading" (issue 2149): what the answer says about the images
   * of a capture decides the row's source, so every way it can say less, or something else, is read here. The texts beside
   * it are never discarded for it, except where an image alone is not a chat and so has nothing to be titled from.
   */
  describe('a chat screenshot is read from the answer, and a row names an app only from the closed list', () => {
    const texts = { language: 'English', title: 'Send Els the March invoice', message: 'Els Maes asked on WhatsApp.', readings: [] };
    const answered = (chat: unknown) => readProposal(JSON.stringify({ ...texts, chat }), { wordless: true });
    const chatOf = (read: ReturnType<typeof readProposal>) => ('proposal' in read ? read.proposal.chat : 'discarded');

    it.each([
      {
        situation: 'a chat in an app of the list, from a named sender',
        chat: { isChat: true, app: 'WhatsApp', sender: 'Els Maes', messages: 'Can you send me the March invoice before Friday?' },
        expected: { app: { id: 'chat-whatsapp', name: 'WhatsApp' }, sender: 'Els Maes', messages: 'Can you send me the March invoice before Friday?' },
      },
      {
        situation: 'a chat whose app could not be told',
        chat: { isChat: true, app: 'Chat', sender: 'Els Maes', messages: 'Hi' },
        expected: { app: { id: 'chat', name: 'Chat' }, sender: 'Els Maes', messages: 'Hi' },
      },
      {
        situation: 'a chat in an app outside the list',
        chat: { isChat: true, app: 'Viber', sender: 'Els Maes', messages: 'Hi' },
        expected: { app: { id: 'chat', name: 'Chat' }, sender: 'Els Maes', messages: 'Hi' },
      },
      {
        situation: 'an app written in other capitals',
        chat: { isChat: true, app: 'whatsapp', sender: 'Els Maes', messages: 'Hi' },
        expected: { app: { id: 'chat-whatsapp', name: 'WhatsApp' }, sender: 'Els Maes', messages: 'Hi' },
      },
      {
        situation: 'a chat with no readable sender',
        chat: { isChat: true, app: 'Signal', sender: '   ', messages: 'Hi' },
        expected: { app: { id: 'chat-signal', name: 'Signal' }, sender: null, messages: 'Hi' },
      },
      {
        situation: 'a sender longer than a title may be',
        chat: { isChat: true, app: 'Slack', sender: 'x'.repeat(250), messages: 'Hi' },
        expected: { app: { id: 'chat-slack', name: 'Slack' }, sender: 'x'.repeat(200), messages: 'Hi' },
      },
    ])('reads $situation', ({ chat, expected }) => {
      expect(chatOf(answered(chat))).toEqual(expected);
    });

    it.each([
      { situation: 'the images are not a chat', chat: { isChat: false, app: '', sender: '', messages: '' } },
      { situation: 'the answer says nothing of them', chat: undefined },
      { situation: 'the answer about them is not an object', chat: 'a chat' },
    ])('is not a chat where $situation, and an image alone then has nothing to be titled from', ({ chat }) => {
      expect(answered(chat)).toEqual({ discarded: 'the images are not a chat and the capture has no words' });
    });

    it('keeps the texts written from words where the images are not a chat', () => {
      const read = readProposal(JSON.stringify({ ...texts, chat: { isChat: false, app: '', sender: '', messages: '' } }), { wordless: false });

      expect(read).toHaveProperty('proposal.title', 'Send Els the March invoice');
      expect(chatOf(read)).toBeNull();
    });

    it('reads no chat where no image was sent, whatever the answer holds', () => {
      expect(chatOf(readProposal(JSON.stringify({ ...texts, chat: { isChat: true, app: 'WhatsApp', sender: 'Els Maes', messages: 'Hi' } })))).toBeNull();
    });
  });
});

describe('Triage', () => {
  describe("an email is read with its subject, marked, and no other note is", () => {
    const MAILBOXES = new Map([
      ['gmail', '(no subject)'],
      ['outlook', '(no subject)'],
    ]);
    const mail = { title: 'Reply to Bryton', textsSettledAt: null, textsProposedAt: null };
    const marked = 'Email subject: Reply to Bryton\n\nCan you answer before Friday?';

    it.each([
      { situation: 'a Gmail email', source: 'gmail', read: marked },
      { situation: 'an Outlook email', source: 'outlook', read: marked },
      { situation: 'a note typed in Cockpit', source: 'internal', read: 'Can you answer before Friday?' },
      { situation: 'a Teams message', source: 'teams', read: 'Can you answer before Friday?' },
      { situation: 'a text message', source: 'twilio', read: 'Can you answer before Friday?' },
      { situation: 'an email whose texts are already settled', source: 'outlook', textsSettledAt: '2026-10-01T09:00:00.000Z', read: 'Can you answer before Friday?' },
      { situation: 'an email whose title is already a proposal, as on a retry', source: 'outlook', textsProposedAt: '2026-10-01T09:00:00.000Z', read: 'Can you answer before Friday?' },
      { situation: 'an email with no subject', source: 'gmail', title: '(no subject)', read: 'Can you answer before Friday?' },
    ])('reads $situation as it should', ({ source, read, ...changed }) => {
      expect(noteAsRead({ ...mail, source, ...changed }, 'Can you answer before Friday?', MAILBOXES)).toBe(read);
    });
  });
});
