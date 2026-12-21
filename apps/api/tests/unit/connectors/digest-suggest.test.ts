import { describe, expect, it } from 'vitest';
import { waitOf } from '../../../src/connectors/digest-suggest.js';

/**
 * L1: how long a press of *Suggest places* waits ("Reading digest: you can add only sites you already know…", issue 2453): the stated 20
 * and 5 seconds unless the backend suite names shorter, never longer.
 */
describe('Reading digest', () => {
  describe('Suggest places waits the stated time unless the environment names a shorter one', () => {
    it.each([
      { situation: 'nothing is set', configured: undefined, waits: 20 },
      { situation: 'it is empty', configured: '', waits: 20 },
      { situation: 'it is not a number', configured: 'abc', waits: 20 },
      { situation: 'it is zero', configured: '0', waits: 20 },
      { situation: 'it is negative', configured: '-3', waits: 20 },
      { situation: 'it is a shorter time', configured: '0.3', waits: 0.3 },
      { situation: 'it is a longer time', configured: '600', waits: 20 },
    ])('waits $waits seconds where $situation', ({ configured, waits }) => {
      expect(waitOf(configured, 20)).toBe(waits);
    });
  });
});
