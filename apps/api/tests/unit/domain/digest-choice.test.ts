import { describe, expect, it } from 'vitest';
import { holdTheChoice, type ChoiceAsked, type ChoiceEntry } from '../../../src/domain/digest-choice.js';

/** L1: Claude's choice held to the person's numbers ("Reading digest: nothing reads the newsletters you added…", issue 2446). */
const asked = (over: Partial<ChoiceAsked> = {}): ChoiceAsked => ({
  atMost: 3,
  outsideAtMost: 1,
  categories: ['Security', 'AI agents'],
  shown: Array.from({ length: 8 }, () => ({ advertisement: false })),
  earlier: 0,
  ...over,
});
const entry = (story: number, pick: ChoiceEntry['pick'], over: Partial<ChoiceEntry> = {}): ChoiceEntry => ({ story, sameAs: null, category: null, pick, ...over });
const picks = (held: ReturnType<typeof holdTheChoice>) => held.stories.map((one) => `${one.story}:${one.pick}`).join(' ');

describe('Reading digest', () => {
  describe('Claude’s choice is held to your numbers', () => {
    it('keeps the first picks answered when more are picked than the first number allows', () => {
      const held = holdTheChoice(asked(), [entry(5, 'fits'), entry(2, 'fits'), entry(7, 'fits'), entry(1, 'fits')]);

      expect(held.picked).toEqual([5, 2, 7]);
      expect(held.stories.filter((one) => one.pick !== 'no').map((one) => one.story)).toEqual([2, 5, 7]);
    });

    it('keeps no more outside than the second number, and none where it is 0', () => {
      const answer = [entry(1, 'outside'), entry(2, 'outside'), entry(3, 'fits')];

      expect(holdTheChoice(asked(), answer).picked).toEqual([1, 3]);
      expect(holdTheChoice(asked({ outsideAtMost: 0 }), answer).picked).toEqual([3]);
    });

    it('never picks an advertisement, and says no to it', () => {
      const shown = asked().shown.map((one, at) => ({ advertisement: at === 1 }));

      const held = holdTheChoice(asked({ shown }), [entry(2, 'fits'), entry(1, 'fits')]);

      expect(held.picked).toEqual([1]);
      expect(held.stories[1]).toMatchObject({ story: 2, pick: 'no' });
    });

    it('never picks a repeat, and names the first story it repeats', () => {
      const held = holdTheChoice(asked(), [entry(1, 'fits'), entry(2, 'fits', { sameAs: 1 })]);

      expect(held.picked).toEqual([1]);
      expect(held.stories[1]).toMatchObject({ story: 2, sameAs: 1, pick: 'no' });
    });

    it('counts a repeat of a repeat as a repeat of the first', () => {
      const held = holdTheChoice(asked(), [entry(1, 'fits'), entry(2, 'no', { sameAs: 1 }), entry(3, 'fits', { sameAs: 2 })]);

      expect(held.stories[2]).toMatchObject({ story: 3, sameAs: 1, pick: 'no' });
    });

    it('ignores a repeat that names a later or the same story, or one never shown', () => {
      const held = holdTheChoice(asked(), [entry(2, 'fits', { sameAs: 5 }), entry(3, 'fits', { sameAs: 3 }), entry(4, 'fits', { sameAs: 99 })]);

      expect(held.picked).toEqual([2, 3, 4]);
      expect(held.stories.map((one) => one.sameAs)).toEqual([null, null, null, null, null, null, null, null]);
    });

    it('gives a category in other words in the person’s own spelling, and none for one they never wrote', () => {
      const held = holdTheChoice(asked(), [entry(1, 'fits', { category: ' ai AGENTS ' }), entry(2, 'fits', { category: 'Cooking' })]);

      expect(held.stories.map((one) => one.category).slice(0, 3)).toEqual(['AI agents', null, null]);
    });

    it('ignores a story never shown, and one of an earlier day, and takes the first answer for a story answered twice', () => {
      const held = holdTheChoice(asked({ earlier: 2 }), [entry(99, 'fits'), entry(0, 'fits'), entry(2, 'fits'), entry(3, 'fits'), entry(3, 'no')]);

      expect(held.picked).toEqual([3]);
      expect(held.stories.map((one) => one.story)).toEqual([3, 4, 5, 6, 7, 8]);
    });

    it('counts a story it left out as no', () => {
      const held = holdTheChoice(asked(), [entry(1, 'fits')]);

      expect(picks(held)).toBe('1:fits 2:no 3:no 4:no 5:no 6:no 7:no 8:no');
    });

    it('lets a repeat name an earlier day’s story', () => {
      const held = holdTheChoice(asked({ earlier: 2 }), [entry(3, 'fits', { sameAs: 1 }), entry(4, 'fits')]);

      expect(held.stories[0]).toMatchObject({ story: 3, sameAs: 1, pick: 'no' });
      expect(held.picked).toEqual([4]);
    });
  });
});
