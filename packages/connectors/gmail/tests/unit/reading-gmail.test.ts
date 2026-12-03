import { describe, expect, it } from 'vitest';
import {
  cockpitLabelIn,
  conversationFrom,
  conversationReadOf,
  emailHistoryPage,
  emailIdIn,
  emailMarked,
  emailSourceId,
  historyPage,
  labelChange,
  labelChangeRefusal,
  othersOn,
  stillMarked,
} from '../../src/messages.js';
import { linkedInConversationOf } from '../../src/linkedin.js';
import { COCKPIT_LABEL_ID, historyAnswer, historyRecord, labelsAnswer, message, threadAnswer } from '../gmail-payloads.js';
import { linkedInNotification } from '../linkedin-notifications.js';

/**
 * L1: what Gmail's answers are read to mean - the conversation an Item is made
 * from, what a history page says changed, which label is Cockpit's and which
 * refusals of a label change are worth asking again. Pure: each takes an answer
 * already parsed ("Build Gmail as a connector package on the SDK,
 * unregistered", issue 943; ported from the core's own tests of the same
 * readers, which stay until Gmail leaves it).
 */

describe('Capture', () => {
  describe('an Item from Gmail carries the conversation’s subject, text, sender and link, as a Task', () => {
    const address = 'anna@example.com';
    it.each([
      {
        situation: 'a plain-text message',
        thread: threadAnswer('t-plain', [
          message('t-plain', {
            id: 'm1',
            sentAt: '2026-10-01T08:30:00Z',
            subject: 'Quarterly figures',
            from: '"Pieter Claes" <pieter@example.com>',
            plain: 'Send the Q3 figures\r\nbefore Friday.',
          }),
        ]),
        becomes: {
          title: 'Quarterly figures',
          text: 'Send the Q3 figures\nbefore Friday.',
          sender: 'Pieter Claes',
          sentAt: '2026-10-01T08:30:00.000Z',
        },
      },
      {
        situation: 'an HTML-only message',
        thread: threadAnswer('t-html', [
          message('t-html', {
            id: 'm1',
            sentAt: '2026-10-01T08:30:00Z',
            subject: 'Lunch',
            from: 'lotte@example.com',
            html: '<html><head><style>p{color:red}</style></head><body><p>Lunch on <b>Thursday</b>?</p><p>Fish &amp; chips&nbsp;&#8212; Lotte</p></body></html>',
          }),
        ]),
        becomes: { title: 'Lunch', text: 'Lunch on Thursday?\nFish & chips — Lotte', sender: 'lotte@example.com' },
      },
      {
        situation: 'a message with both parts, whose plain text is read',
        thread: threadAnswer('t-both', [
          message('t-both', { id: 'm1', sentAt: '2026-10-01T08:30:00Z', subject: 'Both', plain: 'Plain words', html: '<p>HTML words</p>' }),
        ]),
        becomes: { title: 'Both', text: 'Plain words', sender: 'Pieter Claes' },
      },
      {
        situation: 'several labelled messages, and a reply after them that is not',
        thread: threadAnswer('t-many', [
          message('t-many', { id: 'm1', sentAt: '2026-10-01T08:00:00Z', subject: 'Contract', plain: 'First draft' }),
          message('t-many', { id: 'm2', sentAt: '2026-10-02T08:00:00Z', subject: 'Re: Contract', plain: 'Signed version' }),
          message('t-many', {
            id: 'm3',
            sentAt: '2026-10-03T08:00:00Z',
            subject: 'Re: Contract',
            plain: 'Thanks!',
            labelled: false,
          }),
        ]),
        becomes: { title: 'Re: Contract', text: 'Signed version', sentAt: '2026-10-02T08:00:00.000Z' },
        opens: 'm2',
      },
      {
        situation: 'no subject',
        thread: threadAnswer('t-none', [message('t-none', { id: 'm1', sentAt: '2026-10-01T08:30:00Z', plain: 'Untitled words' })]),
        becomes: { title: '(no subject)', text: 'Untitled words' },
      },
      {
        situation: 'no text at all',
        thread: threadAnswer('t-empty', [message('t-empty', { id: 'm1', sentAt: '2026-10-01T08:30:00Z', subject: 'Only a subject', plain: '' })]),
        becomes: { title: 'Only a subject', text: 'Only a subject' },
      },
      {
        situation: 'text that cannot be read',
        thread: threadAnswer('t-garbled', [
          ((sent) => ({ ...sent, payload: { ...sent.payload, body: { size: 3, data: '%%%' } } }))(
            message('t-garbled', { id: 'm1', sentAt: '2026-10-01T08:30:00Z', subject: 'Garbled', plain: 'unused' }),
          ),
        ]),
        becomes: { title: 'Garbled', text: 'Garbled' },
      },
    ])('$situation', ({ thread, becomes, opens = 'm1' }: { thread: ReturnType<typeof threadAnswer>; becomes: object; opens?: string }) => {
      const conversation = conversationFrom(thread, COCKPIT_LABEL_ID, address);

      expect(conversation).toMatchObject({ threadId: thread.id, ...becomes });
      // The email read, not the conversation, whose id is its first email's (issue 1720).
      expect(conversation!.link).toBe(`https://mail.google.com/mail/?authuser=anna%40example.com#all/${opens}`);
    });
  });
});

describe('Capture', () => {
  describe('a history page is read into the conversations that gained the label', () => {
    const labelled = ['INBOX', COCKPIT_LABEL_ID];
    it.each([
      {
        situation: 'a label added to an old conversation',
        records: [historyRecord('11', { labelled: 'm1', threadId: 't-old', with: [COCKPIT_LABEL_ID], labelIds: labelled })],
        gained: ['t-old'],
      },
      {
        situation: 'a new message arriving already labelled, as a filter does it',
        records: [historyRecord('11', { added: 'm2', threadId: 't-new', labelIds: labelled })],
        gained: ['t-new'],
      },
      {
        situation: 'a reply in a conversation already labelled, arriving without the label',
        records: [historyRecord('11', { added: 'm3', threadId: 't-old', labelIds: ['INBOX', 'UNREAD'] })],
        gained: [],
      },
      {
        situation: 'the label added and taken off again within the page',
        records: [
          historyRecord('11', { labelled: 'm1', threadId: 't-old', with: [COCKPIT_LABEL_ID], labelIds: labelled }),
          historyRecord('12', { unlabelled: 'm1', threadId: 't-old', with: [COCKPIT_LABEL_ID], labelIds: ['INBOX'] }),
        ],
        gained: [],
      },
      {
        situation: 'another label added',
        records: [historyRecord('11', { labelled: 'm1', threadId: 't-old', with: ['STARRED'], labelIds: ['INBOX', 'STARRED'] })],
        gained: [],
      },
      {
        situation: 'two messages of one conversation labelled',
        records: [
          historyRecord('11', { labelled: 'm1', threadId: 't-old', with: [COCKPIT_LABEL_ID], labelIds: labelled }),
          historyRecord('12', { labelled: 'm2', threadId: 't-old', with: [COCKPIT_LABEL_ID], labelIds: labelled }),
        ],
        gained: ['t-old'],
      },
      { situation: 'nothing having changed', records: [], gained: [] },
    ])('reads $situation as $gained', ({ records, gained }) => {
      expect(historyPage(historyAnswer(records), COCKPIT_LABEL_ID).gained).toEqual(gained);
    });

    it('carries the mailbox’s position, and where the next page starts', () => {
      expect(historyPage(historyAnswer([], { historyId: '99', nextPageToken: 'more' }), COCKPIT_LABEL_ID)).toMatchObject({
        historyId: '99',
        nextPageToken: 'more',
      });
      expect(historyPage(historyAnswer([], { historyId: '99' }), COCKPIT_LABEL_ID).nextPageToken).toBeNull();
    });
  });

  describe('a history page names every conversation whose label it may have taken off or put back', () => {
    const labelled = ['INBOX', COCKPIT_LABEL_ID];
    it.each([
      {
        situation: 'the label removed',
        records: [historyRecord('11', { unlabelled: 'm1', threadId: 't-off', with: [COCKPIT_LABEL_ID], labelIds: ['INBOX'] })],
        changed: ['t-off'],
      },
      {
        situation: 'a labelled message moved to the bin',
        records: [historyRecord('11', { labelled: 'm1', threadId: 't-bin', with: ['TRASH'], labelIds: ['TRASH', COCKPIT_LABEL_ID] })],
        changed: ['t-bin'],
      },
      {
        situation: 'a labelled message taken out of the bin',
        records: [historyRecord('11', { unlabelled: 'm1', threadId: 't-back', with: ['TRASH'], labelIds: labelled })],
        changed: ['t-back'],
      },
      {
        situation: 'a message deleted for good',
        records: [historyRecord('11', { deleted: 'm1', threadId: 't-gone' })],
        changed: ['t-gone'],
      },
      {
        situation: 'the label added again',
        records: [historyRecord('11', { labelled: 'm1', threadId: 't-again', with: [COCKPIT_LABEL_ID], labelIds: labelled })],
        changed: ['t-again'],
      },
      {
        situation: 'another label added or removed',
        records: [
          historyRecord('11', { labelled: 'm1', threadId: 't-star', with: ['STARRED'], labelIds: ['STARRED', COCKPIT_LABEL_ID] }),
          historyRecord('12', { unlabelled: 'm1', threadId: 't-star', with: ['UNREAD'], labelIds: labelled }),
        ],
        changed: [],
      },
      {
        situation: 'a reply arriving without the label',
        records: [historyRecord('11', { added: 'm3', threadId: 't-old', labelIds: ['INBOX', 'UNREAD'] })],
        changed: [],
      },
    ])('reads $situation as $changed', ({ records, changed }) => {
      expect(historyPage(historyAnswer(records), COCKPIT_LABEL_ID).changed).toEqual(changed);
    });
  });

  describe('a history page is read email by email for a star, and grouped by the conversation each email is in', () => {
    const starred = ['INBOX', 'STARRED'];
    it.each([
      {
        situation: 'two emails of one conversation starred',
        records: [
          historyRecord('11', { labelled: 'm1', threadId: 't', with: ['STARRED'], labelIds: starred }),
          historyRecord('12', { labelled: 'm2', threadId: 't', with: ['STARRED'], labelIds: starred }),
        ],
        reads: [{ threadId: 't', gained: ['m1', 'm2'], changed: ['m1', 'm2'], relabelled: [] }],
      },
      {
        situation: 'one email of a conversation starred and another unstarred',
        records: [
          historyRecord('11', { labelled: 'm1', threadId: 't', with: ['STARRED'], labelIds: starred }),
          historyRecord('12', { unlabelled: 'm2', threadId: 't', with: ['STARRED'], labelIds: ['INBOX'] }),
        ],
        reads: [{ threadId: 't', gained: ['m1'], changed: ['m1', 'm2'], relabelled: [] }],
      },
      {
        situation: 'the star added to an email and taken off it again within the page',
        records: [
          historyRecord('11', { labelled: 'm1', threadId: 't', with: ['STARRED'], labelIds: starred }),
          historyRecord('12', { unlabelled: 'm1', threadId: 't', with: ['STARRED'], labelIds: ['INBOX'] }),
        ],
        reads: [{ threadId: 't', gained: [], changed: ['m1'], relabelled: [] }],
      },
      {
        situation: 'emails of two conversations, one arriving already starred and one deleted for good',
        records: [
          historyRecord('11', { added: 'm1', threadId: 't-new', labelIds: starred }),
          historyRecord('12', { deleted: 'm9', threadId: 't-gone' }),
        ],
        reads: [
          { threadId: 't-new', gained: ['m1'], changed: ['m1'], relabelled: [] },
          { threadId: 't-gone', gained: [], changed: ['m9'], relabelled: [] },
        ],
      },
      {
        situation: 'a reply arriving unstarred',
        records: [historyRecord('11', { added: 'm3', threadId: 't', labelIds: ['INBOX', 'UNREAD'] })],
        reads: [],
      },
    ])('reads $situation', ({ records, reads }) => {
      expect(emailHistoryPage(historyAnswer(records), 'STARRED').conversations).toEqual(reads);
    });
  });

  describe('an email counts as starred only outside the bin and spam', () => {
    it.each([
      { situation: 'starred', labels: ['INBOX', 'STARRED'], counts: true },
      { situation: 'unstarred', labels: ['INBOX'], counts: false },
      { situation: 'starred and in the bin', labels: ['TRASH', 'STARRED'], counts: false },
      { situation: 'starred and marked spam', labels: ['SPAM', 'STARRED'], counts: false },
    ])('counts as starred while it is $situation: $counts', ({ labels, counts }) => {
      expect(emailMarked({ id: 'm1', labelIds: labels }, 'STARRED')).toBe(counts);
    });

    it('is told from a conversation by its source id, which no conversation id can take', () => {
      expect(emailIdIn(emailSourceId('18f0a1b2c3d4e5f1'))).toBe('18f0a1b2c3d4e5f1');
      expect(emailIdIn('18f0a1b2c3d4e5f1')).toBeNull();
    });
  });

  describe('a conversation only you have written in is with whom its first message was sent to', () => {
    it.each([
      { situation: 'one person', to: 'Steven Noels <steven@example.com>', withWhom: 'Steven Noels' },
      { situation: 'two people', to: 'Steven Noels <steven@example.com>, Bob <bob@example.com>', withWhom: 'Steven Noels' },
      { situation: 'a name with a comma in quotes first', to: '"Noels, Steven" <steven@example.com>, Bob <bob@example.com>', withWhom: 'Noels, Steven' },
    ])('names the first when it was sent to $situation', ({ to, withWhom }) => {
      const thread = threadAnswer('t', [
        message('t', { id: 'm1', sentAt: '2026-10-01T08:00:00Z', plain: 'Dinner?', from: 'Anna Peeters <anna@example.com>', to }),
      ]);
      thread.messages[0]!.labelIds = ['SENT'];

      expect(conversationReadOf(thread, 'anna@example.com')?.withWhom).toBe(withWhom);
    });
  });

  describe('Open on a followed conversation shows its latest email, not its first', () => {
    it('links the latest of three emails, whose conversation’s id is its first’s', () => {
      // Gmail gives a conversation its first email's id, which with conversation view off opens that email (issue 1720).
      const thread = threadAnswer('m1', [
        message('m1', { id: 'm1', sentAt: '2026-10-01T08:00:00Z', plain: 'Dinner?' }),
        message('m1', { id: 'm2', sentAt: '2026-10-02T08:00:00Z', plain: 'Thursday?' }),
        message('m1', { id: 'm3', sentAt: '2026-10-03T08:00:00Z', plain: 'Thursday it is.' }),
      ]);

      expect(conversationReadOf(thread, 'anna@example.com')?.link).toBe('https://mail.google.com/mail/?authuser=anna%40example.com#all/m3');
    });
  });

  describe('a followed conversation’s preview shows what its latest email adds, not the earlier email it quotes', () => {
    const latestOf = (plain: string) =>
      conversationReadOf(threadAnswer('t', [message('t', { id: 'm1', sentAt: '2026-10-01T08:00:00Z', plain })]), 'anna@example.com')!.latest.excerpt;

    it.each([
      {
        situation: 'Outlook’s separator and Dutch header, as a production reply carried it',
        plain:
          'Ja, ik ben thuis.\r\n\r\n________________________________\r\nVan: Michael Vanhoutte <michael@example.com>\r\nVerzonden: zondag 8 november 2026 17:53\r\nAan: Anna <anna@example.com>\r\nOnderwerp: Re: test2\r\n\r\nik kan morgen',
        keeps: 'Ja, ik ben thuis.',
      },
      {
        situation: 'an English From and Sent header with no separator',
        plain: 'Friday works.\r\nFrom: Steven Noels <steven@example.com>\r\nSent: Monday, 2 November 2026 09:00\r\nTo: Anna\r\nSubject: Dinner\r\n\r\nThursday?',
        keeps: 'Friday works.',
      },
      {
        situation: 'Gmail’s Dutch reply line',
        plain: 'Prima.\r\n\r\nOp zo 8 nov 2026 om 17:53 schreef Michael Vanhoutte <michael@example.com>:\r\n> ik kan morgen',
        keeps: 'Prima.',
      },
      {
        situation: 'Gmail’s English reply line, wrapped over two lines',
        plain: 'Sounds good.\r\n\r\nOn Sun, 8 Nov 2026 at 17:53, Michael Vanhoutte\r\n<michael@example.com> wrote:\r\n> Tomorrow?',
        keeps: 'Sounds good.',
      },
      { situation: 'quoted lines alone', plain: 'Agreed.\r\n> Shall we say Friday?\r\n> Anna', keeps: 'Agreed.' },
      {
        situation: 'nothing but a quote, which is kept rather than left empty',
        plain: '> Shall we say Friday?',
        keeps: '> Shall we say Friday?',
      },
      {
        situation: 'a From: in the message’s own words, with no Sent after it',
        plain: 'From: the desk of Anna. Thursday is fine.',
        keeps: 'From: the desk of Anna. Thursday is fine.',
      },
    ])('$situation', ({ plain, keeps }) => {
      expect(latestOf(plain)).toBe(keeps);
    });
  });

  describe('a conversation counts as labelled while a message carrying the label is outside the bin', () => {
    it.each([
      { situation: 'one labelled message', messages: [{ labelled: true }], counts: true },
      { situation: 'the label taken off its only message', messages: [{ labelled: false }], counts: false },
      { situation: 'its only labelled message in the bin', messages: [{ labelled: true, trashed: true }], counts: false },
      {
        situation: 'one labelled message binned and another still labelled',
        messages: [{ labelled: true, trashed: true }, { labelled: true }],
        counts: true,
      },
      { situation: 'no messages left', messages: [], counts: false },
    ])('$situation: $counts', ({ messages, counts }) => {
      const thread = threadAnswer(
        't',
        messages.map((one, at) => message('t', { id: `m${at}`, sentAt: '2026-10-01T08:30:00Z', plain: 'x', ...one })),
      );
      expect(stillMarked(thread, COCKPIT_LABEL_ID)).toBe(counts);
    });
  });

  describe('taking the label off a conversation or putting it back touches the Cockpit label alone', () => {
    it.each([
      { situation: 'taking it off', wanted: false, change: { removeLabelIds: [COCKPIT_LABEL_ID] } },
      { situation: 'putting it back', wanted: true, change: { addLabelIds: [COCKPIT_LABEL_ID] } },
    ])('$situation', ({ wanted, change }) => {
      expect(labelChange(COCKPIT_LABEL_ID, wanted)).toEqual(change);
    });
  });

  describe('a label change Gmail only holds back is asked again, and one it will never take is not', () => {
    const because = (reason: string) => ({ error: { code: 403, errors: [{ domain: 'usageLimits', reason }] } });
    it.each([
      { situation: '429', status: 429, answer: null, refusal: 'later' },
      { situation: '403 for the user’s rate limit', status: 403, answer: because('userRateLimitExceeded'), refusal: 'later' },
      { situation: '403 for the project’s rate limit', status: 403, answer: because('rateLimitExceeded'), refusal: 'later' },
      { situation: '503', status: 503, answer: null, refusal: 'later' },
      { situation: '403 for want of permission', status: 403, answer: because('insufficientPermissions'), refusal: 'never' },
      { situation: '403 with no reason', status: 403, answer: null, refusal: 'never' },
      { situation: '400', status: 400, answer: { error: { code: 400, message: 'Invalid label' } }, refusal: 'never' },
    ] as const)('$situation: $refusal', ({ status, answer, refusal }) => {
      expect(labelChangeRefusal(status, answer)).toBe(refusal);
    });
  });

  describe("a Gmail conversation's addresses are everyone's on it except yours", () => {
    const YOU = 'anna@example.com';
    const sent = (one: ReturnType<typeof message>) => ((one.labelIds = ['SENT']), one);
    const others = (...messages: ReturnType<typeof message>[]) => conversationReadOf(threadAnswer('t', messages), YOU)?.addresses;

    it.each([
      {
        situation: 'a received email, From Bart, To you',
        messages: [message('t', { id: 'm1', sentAt: '2026-10-01T08:00:00Z', plain: 'x', from: 'Bart Peeters <bart@cubigo.com>', to: YOU })],
        addresses: ['bart@cubigo.com'],
      },
      {
        situation: 'an email you sent, To Bart, Cc Anna',
        messages: [
          sent(message('t', { id: 'm1', sentAt: '2026-10-01T08:00:00Z', plain: 'x', from: `Anna Peeters <${YOU}>`, to: 'Bart <bart@cubigo.com>', cc: 'Anna Claes <anna.claes@cubigo.com>' })),
        ],
        addresses: ['bart@cubigo.com', 'anna.claes@cubigo.com'],
      },
      {
        situation: 'several messages naming the same person',
        messages: [
          message('t', { id: 'm1', sentAt: '2026-10-01T08:00:00Z', plain: 'x', from: 'Bart <bart@cubigo.com>' }),
          message('t', { id: 'm2', sentAt: '2026-10-02T08:00:00Z', plain: 'y', from: 'Bart <bart@cubigo.com>' }),
        ],
        addresses: ['bart@cubigo.com'],
      },
      {
        situation: 'the same address in another case',
        messages: [
          message('t', { id: 'm1', sentAt: '2026-10-01T08:00:00Z', plain: 'x', from: 'Bart <Bart@Cubigo.COM>' }),
          message('t', { id: 'm2', sentAt: '2026-10-02T08:00:00Z', plain: 'y', from: 'bart@cubigo.com' }),
        ],
        addresses: ['bart@cubigo.com'],
      },
      {
        situation: 'a name with an address, a bare address and a group in To',
        messages: [
          message('t', {
            id: 'm1',
            sentAt: '2026-10-01T08:00:00Z',
            plain: 'x',
            from: '"Peeters, Bart" <bart@cubigo.com>',
            to: `${YOU}, lien@cubigo.com, Project team: jan@cubigo.com, els@cubigo.com;`,
          }),
        ],
        addresses: ['bart@cubigo.com', 'lien@cubigo.com', 'jan@cubigo.com', 'els@cubigo.com'],
      },
      {
        // Inferred: a send-as alias is yours, as Gmail's Sent label says the message is.
        situation: 'a message sent from the mailbox under another From',
        messages: [
          message('t', { id: 'm1', sentAt: '2026-10-01T08:00:00Z', plain: 'x', from: 'Bart <bart@cubigo.com>', to: 'Anna <anna@work.example>' }),
          sent(message('t', { id: 'm2', sentAt: '2026-10-02T08:00:00Z', plain: 'y', from: 'Anna <anna@work.example>', to: 'Bart <bart@cubigo.com>' })),
        ],
        addresses: ['bart@cubigo.com'],
      },
      {
        situation: 'a header holding something that is not an address',
        messages: [
          message('t', {
            id: 'm1',
            sentAt: '2026-10-01T08:00:00Z',
            plain: 'x',
            from: '"bart@cubigo.com" <bart@mail.cubigo.com>',
            to: 'undisclosed-recipients:;',
            cc: 'Not an address, (comment@example.com) nobody@nowhere',
          }),
        ],
        addresses: ['bart@mail.cubigo.com'],
      },
    ])('$situation', ({ messages, addresses }) => {
      expect(others(...messages)).toEqual(addresses);
    });

    it('reads none from a LinkedIn notification conversation, whose only address is the notification sender', () => {
      const notification = linkedInNotification('g-1', { id: 'n1', sentAt: '2026-10-01T08:00:00Z' });
      const read = linkedInConversationOf(threadAnswer('g-1', [notification as ReturnType<typeof message>]));

      expect(read).not.toBeNull();
      expect(read?.addresses ?? []).toEqual([]);
    });

    it('reads one message alone, as a turn is reported, for the people on that message but you', () => {
      const reply = message('t', { id: 'm3', sentAt: '2026-10-03T08:00:00Z', plain: 'z', from: 'Lien <lien@cubigo.com>', to: YOU, cc: 'Bart <bart@cubigo.com>' });

      expect(othersOn([reply], YOU)).toEqual(['lien@cubigo.com', 'bart@cubigo.com']);
    });
  });
});

describe('Connector management', () => {
  describe('a Gmail connection following the label is checked only where the mailbox has a label called Cockpit', () => {
    it.each([
      { situation: 'a label called Cockpit', answer: labelsAnswer(), finds: COCKPIT_LABEL_ID },
      { situation: 'one called cockpit, Gmail keeping names whatever their case', answer: labelsAnswer({ named: 'cockpit' }), finds: COCKPIT_LABEL_ID },
      { situation: 'no such label', answer: labelsAnswer({ cockpit: false }), finds: null },
      { situation: 'a label whose name only starts Cockpit', answer: labelsAnswer({ named: 'Cockpit/Later' }), finds: null },
      { situation: 'an answer with no labels in it', answer: {}, finds: null },
    ])('finds $situation', ({ answer, finds }) => {
      expect(cockpitLabelIn(answer)).toBe(finds);
    });
  });
});
