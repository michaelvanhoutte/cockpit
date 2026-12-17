import { describe, expect, it } from 'vitest';
import { readReadItems } from '../../../src/assistant/read-items.js';

/**
 * L1: how the arguments of the assistant's own lookup are read. What it finds is
 * tests/integration/http/assistant.test.ts.
 */
describe('Assistant', () => {
  describe('a lookup Claude got wrong is refused in words, never answered as if it had asked for something else', () => {
    it.each([
      { situation: 'a day that does not exist', args: { dashboard: 'Home', today: '2026-02-30' }, why: /today must be a date/ },
      { situation: 'ids as text beside a Dashboard', args: { dashboard: 'Home', ids: 'i1' }, why: /ids must be a list/ },
      { situation: 'an argument it does not have', args: { dashboard: 'Home', panel: 'Rent' }, why: /takes no panel/ },
      { situation: 'a Dashboard and ids', args: { dashboard: 'Home', ids: ['i1'] }, why: /not both/ },
      { situation: 'more than 20 ids', args: { ids: Array(21).fill('i1') }, why: /at most 20/ },
    ])('$situation', ({ args, why }) => {
      expect(readReadItems(args)).toEqual({ ok: false, refusal: expect.stringMatching(why) });
    });

    it('reads one that is right', () => {
      expect(readReadItems({ dashboard: 'Home', today: '2026-02-28' })).toEqual({ ok: true, dashboard: 'Home', today: '2026-02-28', after: null });
    });
  });
});
