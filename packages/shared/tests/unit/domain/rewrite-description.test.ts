import { describe, expect, it } from 'vitest';
import { REWRITE_OPEN_FOR_MS, REWRITE_TEXT_READ, rewriteIsUnderWay, whyNotRewritten } from '../../../src/domain/rewrite-description.js';

/**
 * L1: what may be rewritten, and how long a rewrite is read as under way ("Item form: a description can't be rewritten once words
 * were added at its end…", issue 2160). The form draws the button by this rule and the Worker refuses by it.
 */

describe('Triage', () => {
  describe('a description is rewritten only while it can be rewritten whole', () => {
    it('refuses a description of 20,001 characters, and says why', () => {
      expect(whyNotRewritten({ description: 'a'.repeat(REWRITE_TEXT_READ + 1), completedAt: null })).toMatch(/over 20,000 characters/);
    });

    it('runs on exactly 20,000 characters', () => {
      expect(whyNotRewritten({ description: 'a'.repeat(REWRITE_TEXT_READ), completedAt: null })).toBeUndefined();
    });

    it.each([null, '', '  \n '])('refuses no description at all (%j)', (description) => {
      expect(whyNotRewritten({ description, completedAt: null })).toBe('there is no description to rewrite');
    });

    it('refuses a finished Item', () => {
      expect(whyNotRewritten({ description: 'Pay the rent.', completedAt: '2026-12-01T10:00:00.000Z' })).toBe('a finished Item is not rewritten');
    });
  });

  describe('a rewrite is under way while its row is pending and recent', () => {
    const now = Date.parse('2026-12-03T12:00:00.000Z');
    const row = (over: Partial<{ status: string; looksAt: string | null; attemptedAt: string }>) => ({ status: 'pending', looksAt: 'rewrite', attemptedAt: '2026-12-03T11:59:00.000Z', ...over });

    it('reads a pending row looking at the description as under way', () => {
      expect(rewriteIsUnderWay(row({}), now)).toBe(true);
    });

    it('does not read a settled row, or one looking at something else, as under way', () => {
      expect(rewriteIsUnderWay(row({ status: 'rewritten' }), now)).toBe(false);
      expect(rewriteIsUnderWay(row({ status: 'left-as-is' }), now)).toBe(false);
      expect(rewriteIsUnderWay(row({ looksAt: 'texts-and-panel' }), now)).toBe(false);
      // A Split's tidy of the words is not a rewrite of them.
      expect(rewriteIsUnderWay(row({ looksAt: 'description' }), now)).toBe(false);
      expect(rewriteIsUnderWay(row({ looksAt: null }), now)).toBe(false);
    });

    it('stops reading a pending row as under way once the job must have been lost', () => {
      expect(rewriteIsUnderWay(row({ attemptedAt: new Date(now - REWRITE_OPEN_FOR_MS + 1_000).toISOString() }), now)).toBe(true);
      expect(rewriteIsUnderWay(row({ attemptedAt: new Date(now - REWRITE_OPEN_FOR_MS).toISOString() }), now)).toBe(false);
    });
  });
});
