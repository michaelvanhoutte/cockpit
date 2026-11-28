import { describe, expect, it } from 'vitest';
import { DESCRIPTION_MAX_LENGTH, GUIDANCE_FAITHFUL_TEXT } from '@cockpit/shared';
import { buildMergeItems } from '../../../../src/ai/prompts/merge-items.v1.js';
import { readMergedText } from '../../../../src/ai/merge-text.js';
import { readStory } from '../../../../src/ai/story-text.js';

/**
 * L1: what a Merge's description is joined from is built purely from the
 * merged Item's title, its description and the words its originals left
 * ("Faithful text", issue 2042), bounded however many are handed over, and what
 * the model answers is read without ever changing anything on a bad answer.
 * Whether the real model keeps every fact is the contract tier's
 * (tests/contract/merge-items.v1.test.ts).
 */

describe('Triage', () => {
  describe('the merge prompt keeps every fact, under the one rule for words a person wrote', () => {
    it('is v1, on Sonnet, and carries the rule and the keep-every-fact instruction', () => {
      const prompt = buildMergeItems({ title: 'T', description: null, words: ['a'], held: 1 });

      expect(prompt.version).toBe('v1');
      expect(prompt.model).toBe('claude-sonnet-5-5');
      expect(prompt.system.instructions).toContain(GUIDANCE_FAITHFUL_TEXT);
      expect(prompt.system.instructions).toContain('Keep every fact each original states');
    });

    it('answers with a language first, then the description', () => {
      const { schema } = buildMergeItems({ title: 'T', description: null, words: [], held: 0 });

      expect(Object.keys((schema as { properties: object }).properties)).toEqual(['language', 'description']);
    });
  });

  describe('a merge is joined from the title, the description it has and the first 50 words, each cut to 1,000 characters', () => {
    it('numbers the words in the order they were written, on one line each', () => {
      const { message } = buildMergeItems({
        title: 'Make dentist appointment',
        description: 'the crossing',
        words: ['Make dentist appointment', 'Dr. Peeters,\nbefore March'],
        held: 2,
      });

      expect(message).toContain('Merged item title: "Make dentist appointment"');
      expect(message).toContain('Description it has now: "the crossing"');
      expect(message).toContain('1. "Make dentist appointment"');
      expect(message).toContain('2. "Dr. Peeters,\\nbefore March"');
    });

    it('reads 50 of 60 words, says how many there are, and cuts each at 1,000 characters', () => {
      const { message } = buildMergeItems({
        title: 'T',
        description: null,
        words: Array.from({ length: 60 }, (_, at) => (at === 0 ? 'z'.repeat(1_500) : `w${at}`)),
        held: 60,
      });

      expect(message.match(/^\d+\. "/gm)).toHaveLength(50);
      expect(message).toContain('(the first 50 of 60)');
      expect(message).toContain(`1. "${'z'.repeat(1_000)}"`);
      expect(message).not.toContain('z'.repeat(1_001));
    });
  });

  describe('what Claude answers is a description, or nothing is changed', () => {
    it.each([
      { situation: 'a language and a description', answer: JSON.stringify({ language: 'English', description: ' Dr. Peeters, before March. ' }), read: { description: 'Dr. Peeters, before March.' } },
      { situation: 'text that is not JSON', answer: 'Sure!', read: { discarded: 'the answer was not JSON' } },
      { situation: 'an answer with no description', answer: JSON.stringify({ language: 'English' }), read: { discarded: 'the answer was not a language and a description' } },
      { situation: 'an empty description', answer: JSON.stringify({ language: 'English', description: ' ' }), read: { discarded: 'the description was empty' } },
      { situation: 'a description past what one may hold', answer: JSON.stringify({ language: 'English', description: 'a'.repeat(DESCRIPTION_MAX_LENGTH + 1) }), read: { discarded: 'the description was too long' } },
      { situation: 'no answer at all', answer: undefined, read: { discarded: 'the answer carried no text' } },
    ])('$situation', ({ answer, read }) => {
      expect(readMergedText(answer)).toEqual(read);
    });
  });

  describe('a story\'s proposed title is read only where one was asked for, and costs the title alone where it will not do', () => {
    const story = (title: unknown) => JSON.stringify({ language: 'English', story: 'A story.', title });

    it.each([
      { situation: 'a title asked for', title: ' The crossing ', asked: true, read: { story: 'A story.', title: 'The crossing' } },
      { situation: 'a title not asked for', title: 'The crossing', asked: false, read: { story: 'A story.' } },
      { situation: 'an empty title', title: '  ', asked: true, read: { story: 'A story.' } },
      { situation: 'a title past a name\'s length', title: 'x'.repeat(61), asked: true, read: { story: 'A story.' } },
      { situation: 'a title starting "Combined:"', title: 'combined: Storm +1', asked: true, read: { story: 'A story.' } },
      { situation: 'a title on two lines', title: 'The\ncrossing', asked: true, read: { story: 'A story.', title: 'The crossing' } },
      { situation: 'a title with a control character in it', title: 'The\u0007 cross\u0000ing', asked: true, read: { story: 'A story.', title: 'The cross ing' } },
      { situation: 'a title ending with a count', title: 'The crossing +1', asked: true, read: { story: 'A story.' } },
    ])('$situation', ({ title, asked, read }) => {
      expect(readStory(story(title), asked)).toEqual(read);
    });
  });
});
