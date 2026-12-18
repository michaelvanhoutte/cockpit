import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { UnsupportedSearch, asksForBin, matchesSearch, parseSearch } from './stub-gmail-search.mjs';

//
// Script tier: the stand-in mailbox answers Gmail's search words, and refuses
// the rest by name, so a digest written against it cannot quietly rely on a
// word real Gmail would treat differently ("Local development: the made-up
// mailbox has no newsletters…", issue 2440). Nothing real: the present moment
// is passed in.
//

const NOW = Date.UTC(2026, 11, 18, 12, 0, 0);
const HOUR = 3_600_000;

/** An email as the mailbox holds it, `hoursAgo` before NOW. */
function email({ from = 'Pieter <pieter@example.com>', subject = 'Lunch on Thursday', labelIds = ['INBOX'], hoursAgo = 1 } = {}) {
  return {
    id: 'm',
    labelIds,
    internalDate: String(NOW - hoursAgo * HOUR),
    payload: { headers: [{ name: 'From', value: from }, { name: 'Subject', value: subject }] },
  };
}

const finds = (search, message) => matchesSearch(parseSearch(search), message, NOW);

describe('the made-up mailbox understands Gmail search words', () => {
  // node:test has no it.each: a table is a loop over named cases.
  const cases = [
    { situation: 'after a date keeps mail from that midnight on', search: 'after:2026/12/18', mail: { hoursAgo: 11 }, found: true },
    { situation: 'after a date leaves out mail from the day before', search: 'after:2026/12/18', mail: { hoursAgo: 13 }, found: false },
    { situation: 'before a date keeps mail from the day before', search: 'before:2026-12-18', mail: { hoursAgo: 13 }, found: true },
    { situation: 'before a date leaves out mail from that day', search: 'before:2026-12-18', mail: { hoursAgo: 11 }, found: false },
    { situation: 'after epoch seconds keeps later mail', search: `after:${(NOW - 2 * HOUR) / 1000}`, mail: { hoursAgo: 1 }, found: true },
    { situation: 'after epoch seconds leaves out earlier mail', search: `after:${(NOW - 2 * HOUR) / 1000}`, mail: { hoursAgo: 3 }, found: false },
    { situation: 'before epoch seconds keeps earlier mail', search: `before:${(NOW - 2 * HOUR) / 1000}`, mail: { hoursAgo: 3 }, found: true },
    { situation: 'newer than two days keeps mail from a day ago', search: 'newer_than:2d', mail: { hoursAgo: 24 }, found: true },
    { situation: 'newer than two days leaves out mail from three days ago', search: 'newer_than:2d', mail: { hoursAgo: 72 }, found: false },
    { situation: 'older than two days keeps mail from three days ago', search: 'older_than:2d', mail: { hoursAgo: 72 }, found: true },
    { situation: 'older than two days leaves out mail from a day ago', search: 'older_than:2d', mail: { hoursAgo: 24 }, found: false },
    { situation: 'newer than a month counts thirty days', search: 'newer_than:1m', mail: { hoursAgo: 29 * 24 }, found: true },
    { situation: 'older than a year counts 365 days', search: 'older_than:1y', mail: { hoursAgo: 366 * 24 }, found: true },
    { situation: 'a sender by address', search: 'from:pieter@example.com', mail: {}, found: true },
    { situation: 'a sender by part of the name, in any case', search: 'from:PIETER', mail: {}, found: true },
    { situation: 'a sender who is somebody else', search: 'from:anna', mail: {}, found: false },
    { situation: 'several senders with OR, the second one sending', search: 'from:(anna@example.com OR pieter@example.com)', mail: {}, found: true },
    { situation: 'several senders with OR, none of them sending', search: 'from:(anna@example.com OR lotte@example.com)', mail: {}, found: false },
    { situation: 'a word in the subject', search: 'subject:lunch', mail: {}, found: true },
    { situation: 'part of a word in the subject is not the word', search: 'subject:lun', mail: {}, found: false },
    { situation: 'a quoted phrase of the subject', search: 'subject:"on thursday"', mail: {}, found: true },
    { situation: 'two words in a bracket, both in the subject', search: 'subject:(lunch thursday)', mail: {}, found: true },
    { situation: 'two words in a bracket, one missing', search: 'subject:(lunch friday)', mail: {}, found: false },
    { situation: 'the inbox', search: 'in:inbox', mail: {}, found: true },
    { situation: 'the inbox, for mail that is not in it', search: 'in:inbox', mail: { labelIds: ['SENT'] }, found: false },
    { situation: 'sent mail', search: 'in:sent', mail: { labelIds: ['SENT'] }, found: true },
    { situation: 'drafts', search: 'in:drafts', mail: { labelIds: ['DRAFT'] }, found: true },
    { situation: 'spam', search: 'in:spam', mail: { labelIds: ['SPAM'] }, found: true },
    { situation: 'the bin', search: 'in:trash', mail: { labelIds: ['TRASH'] }, found: true },
    { situation: 'anywhere, in any folder', search: 'in:anywhere', mail: { labelIds: ['TRASH'] }, found: true },
    { situation: 'drafts turned round, for a draft', search: '-in:drafts', mail: { labelIds: ['DRAFT'] }, found: false },
    { situation: 'drafts turned round, for other mail', search: '-in:drafts', mail: {}, found: true },
    { situation: 'a sender turned round, for that sender', search: '-from:pieter', mail: {}, found: false },
    { situation: 'a bracket turned round', search: '-(from:pieter OR from:anna)', mail: {}, found: false },
    { situation: 'two terms together, both true', search: 'from:pieter subject:lunch', mail: {}, found: true },
    { situation: 'two terms together, one false', search: 'from:pieter subject:dinner', mail: {}, found: false },
    { situation: 'OR binds tighter than the terms beside it', search: 'in:inbox subject:dinner OR subject:lunch', mail: {}, found: true },
    { situation: 'a bracket around terms', search: '(from:anna OR from:pieter) subject:lunch', mail: {}, found: true },
    { situation: 'a search of nothing', search: '', mail: {}, found: true },
  ];

  for (const { situation, search, mail, found } of cases) {
    it(`answers ${situation}`, () => {
      assert.equal(finds(search, email(mail)), found);
    });
  }

  it('refuses a word it does not know, naming it', () => {
    for (const [search, term] of [
      ['has:attachment', 'has:attachment'],
      ['label:work', 'label:work'],
      ['newsletter', 'newsletter'],
      ['from:pieter invoice', 'invoice'],
      ['"exact words"', '"exact words"'],
      ['newer_than:2w', 'newer_than:2w'],
      ['after:soon', 'after:soon'],
      ['after:2026/02/31', 'after:2026/02/31'],
      ['in:starred', 'in:starred'],
      ['from:', 'from:'],
      ['from:(a b:c)', 'b:c'],
      ['(from:a', '('],
      ['from:a)', ')'],
      ['from:a OR', 'OR'],
      ['- from:a', '-'],
    ]) {
      assert.throws(() => parseSearch(search), (error) => error instanceof UnsupportedSearch && error.term === term, search);
    }
  });

  it('knows a search asks for the bin only where it says so, and not turned round', () => {
    assert.equal(asksForBin(parseSearch('in:trash')), true);
    assert.equal(asksForBin(parseSearch('in:anywhere from:a')), true);
    assert.equal(asksForBin(parseSearch('from:a OR in:spam')), true);
    assert.equal(asksForBin(parseSearch('-in:trash')), false);
    assert.equal(asksForBin(parseSearch('in:inbox')), false);
  });
});
