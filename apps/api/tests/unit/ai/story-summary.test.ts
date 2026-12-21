import { describe, expect, it } from 'vitest';
import type { AnswerBlock } from '../../../src/ai/page-summary.js';
import { readStorySummary, STORY_SUMMARY_ASKED, STORY_SUMMARY_LENGTH } from '../../../src/ai/story-summary.js';

/**
 * Nothing real: which answers may become a picked story's summary ("Reading digest: you can add only sites you already know…", issue
 * 2453). Whether the real model fetches and answers in this shape is the contract tier's (`one-call.test.ts`).
 */

const FETCHED: AnswerBlock = {
  type: 'web_fetch_tool_result',
  content: { type: 'web_fetch_result', url: 'https://example.com/a', content: { type: 'document' } },
};
const answer = (said: unknown): AnswerBlock => ({ type: 'text', text: JSON.stringify(said) });
const READ = { readable: true, language: 'English', summary: 'A team explains how caching halved its build times.' };

describe('Reading digest', () => {
  describe('A picked web story gets its article’s summary only from an answer that fits, after the article was fetched', () => {
    it('a summary and the language it is written in is a summary', () => {
      expect(readStorySummary([FETCHED, answer(READ)], 'end_turn')).toEqual({ summary: READ.summary, language: 'English' });
    });

    it('folds its whitespace into one line and keeps what it says as it is, for the Item to draw as plain text', () => {
      const messy = { ...READ, summary: '  # Heading\n\n- one\n[a link](https://example.com)  `rm -rf /`  ' };

      expect(readStorySummary([FETCHED, answer(messy)], 'end_turn')).toEqual({ summary: '# Heading - one [a link](https://example.com) `rm -rf /`', language: 'English' });
    });

    it('takes a summary of exactly the longest length, and refuses one a character longer rather than cutting it', () => {
      expect(readStorySummary([FETCHED, answer({ ...READ, summary: 'x'.repeat(STORY_SUMMARY_LENGTH) })], 'end_turn')).toHaveProperty('summary');
      expect(readStorySummary([FETCHED, answer({ ...READ, summary: 'x'.repeat(STORY_SUMMARY_LENGTH + 1) })], 'end_turn')).toHaveProperty('notReadable');
    });

    it('counts characters, not UTF-16 units, so a summary of the longest length with emoji in it is taken', () => {
      const summary = '😀'.repeat(STORY_SUMMARY_LENGTH);

      expect(readStorySummary([FETCHED, answer({ ...READ, summary })], 'end_turn')).toHaveProperty('summary', summary);
    });

    it.each([
      { situation: 'the JSON closed inside the summary', summary: 'It explains caching.\\"}' },
      { situation: 'a closing brace', summary: 'It explains caching.}' },
      { situation: 'a tag left over', summary: 'It explains caching.</br>' },
      { situation: 'a tag in the middle', summary: 'It explains <b>caching</b>.' },
      { situation: 'a quotation mark', summary: 'It explains "caching".' },
      { situation: 'a backslash', summary: 'It explains caching\\n.' },
    ])('$situation is not a summary, since nothing but plain words may reach an Item', ({ summary }) => {
      expect(readStorySummary([FETCHED, answer({ ...READ, summary })], 'end_turn')).toHaveProperty('notReadable');
    });

    it('keeps apostrophes and the punctuation of plain words', () => {
      const summary = "It's a 2-step fix: cache (then reuse) the result; costs fall 40% & latency halves.";

      expect(readStorySummary([FETCHED, answer({ ...READ, summary })], 'end_turn')).toEqual({ summary, language: 'English' });
    });

    it('asks for fewer characters than it accepts, so an answer a third over what was asked is still taken', () => {
      expect(STORY_SUMMARY_ASKED).toBeLessThan(STORY_SUMMARY_LENGTH);
      expect(readStorySummary([FETCHED, answer({ ...READ, summary: 'x'.repeat(Math.floor(STORY_SUMMARY_ASKED * 1.33)) })], 'end_turn')).toHaveProperty('summary');
    });

    it('is not readable where the answer was cut off at the room it was given', () => {
      expect(readStorySummary([FETCHED, answer(READ)], 'max_tokens')).toHaveProperty('notReadable');
    });

    it.each([
      { situation: 'the model said it cannot be read', blocks: [FETCHED, answer({ readable: false, language: '', summary: '' })] },
      { situation: 'an empty summary', blocks: [FETCHED, answer({ ...READ, summary: '   ' })] },
      { situation: 'a field it was never asked for', blocks: [FETCHED, answer({ ...READ, priority: 'high' })] },
      { situation: 'no language', blocks: [FETCHED, answer({ readable: true, summary: READ.summary })] },
      { situation: 'text that is not JSON', blocks: [FETCHED, { type: 'text', text: 'Sure, here is a summary' }] },
      { situation: 'no text', blocks: [FETCHED] },
      { situation: 'no page fetched, however well it fits', blocks: [answer(READ)] },
      {
        situation: 'the fetch returned an error block',
        blocks: [{ type: 'web_fetch_tool_result', content: { type: 'web_fetch_tool_error', error_code: 'url_not_accessible' } }, answer(READ)],
      },
    ])('$situation is not readable', ({ blocks }) => {
      expect(readStorySummary(blocks, 'end_turn')).toHaveProperty('notReadable');
    });

    it.each([
      { situation: 'declined', stop: 'refusal' },
      { situation: 'paused before it finished', stop: 'pause_turn' },
    ])('an answer the model $situation is not readable, however well it fits', ({ stop }) => {
      expect(readStorySummary([FETCHED, answer(READ)], stop)).toHaveProperty('notReadable');
    });
  });
});
