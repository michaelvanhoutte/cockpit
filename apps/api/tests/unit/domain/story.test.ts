import { describe, expect, it } from 'vitest';
import type { Item } from '@cockpit/shared';
import { captureItem } from '../../../src/domain/items.js';
import { applyProposedStory, childrenForStory } from '../../../src/domain/story.js';

/**
 * L1: what is done with what Claude wrote for a Merge's description, and how many
 * children a call reads ("Parent story: Claude
 * rewrites a parent's description from its children…", issue 2084, which removed
 * the rest of the parent story).
 */

const MADE = '2026-11-19T10:00:00.000Z';

function anItem(overrides: Partial<Item> = {}): Item {
  return {
    ...captureItem(
      { commandId: '018f0000-0000-7000-8000-000000000001', workspaceId: 'ws-work', issuedAt: MADE, itemId: '018f0000-0000-7000-8000-000000000002', message: 'Chapter 3' },
      'tenant-default',
    ),
    description: 'Three notes about the crossing.',
    ...overrides,
  };
}

describe('Triage', () => {
  describe("a Merge's rewrite replaces the stitched description while it is Claude's and is dropped once it is yours", () => {
    it('replaces it while nobody has edited it, dropping the clean-up\'s mark and its other readings', () => {
      const written = applyProposedStory(anItem({ textsProposedAt: MADE, readings: [{ title: 'Ferry', description: 'Book the ferry.', meaning: 'a task' }] }), 'Joined text.');

      expect(written).toMatchObject({ description: 'Joined text.', textsSettledAt: null, textsProposedAt: null, readings: null, updatedAt: MADE });
    });

    it('drops it, holding no Review, once you edited the description', () => {
      expect(applyProposedStory(anItem({ textsSettledAt: MADE }), 'Joined text.')).toBeNull();
    });

    it('is no change where the description already says it', () => {
      expect(applyProposedStory(anItem({ description: 'Joined text.' }), 'Joined text.')).toBeNull();
    });
  });

  describe('a call reads at most 50 children, each cut to 1,000 characters', () => {
    const many = (count: number, text = 'x') => Array.from({ length: count }, (_, at) => ({ title: `${text}${at}`, description: text.repeat(3) }));

    it('reads the first 50 in their order and counts the ones left out', () => {
      const { read, leftOut } = childrenForStory(many(57));

      expect(read).toHaveLength(50);
      expect(read[0]!.title).toBe('x0');
      expect(read.at(-1)!.title).toBe('x49');
      expect(leftOut).toBe(7);
    });

    it('cuts a title and a description to 1,000 characters, never between the halves of one', () => {
      const long = 'a'.repeat(999) + '😀' + 'b'.repeat(50);
      const { read } = childrenForStory([{ title: long, description: long }, { title: 'short', description: null }]);

      expect(read[0]!.title).toBe('a'.repeat(999));
      expect(read[0]!.description).toBe('a'.repeat(999));
      expect(childrenForStory([{ title: 'c'.repeat(1_500), description: 'd'.repeat(1_500) }]).read[0]).toEqual({ title: 'c'.repeat(1_000), description: 'd'.repeat(1_000) });
      expect(read[1]).toEqual({ title: 'short', description: null });
    });
  });
});
