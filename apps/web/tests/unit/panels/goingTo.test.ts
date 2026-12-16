import { afterEach, describe, expect, it, vi } from 'vitest';
import { aimGoing, startGoing, takeGoing } from '../../../src/panels/goingTo';

/**
 * L1: going to a result is taken by the one width change the column hiding
 * makes, and lapses where none comes. That the scroll then ends in view is the
 * browser walk's (tests/e2e/dashboards.test.ts).
 */
describe('Dashboards', () => {
  describe('going to a result decides the scroll for the one width change that follows, and no other', () => {
    afterEach(() => {
      takeGoing();
      vi.useRealTimers();
    });

    it('is taken once, with the aim it was given', () => {
      const aim = () => false;
      startGoing();
      aimGoing(aim);
      expect(takeGoing()?.aim).toBe(aim);
      expect(takeGoing()).toBeUndefined();
    });

    it('lapses where the width never changes, so a later change is held as any other', () => {
      vi.useFakeTimers();
      startGoing(() => true);
      vi.advanceTimersByTime(5000);
      expect(takeGoing()).toBeUndefined();
    });

    it('is not started by an aim said while nothing is going', () => {
      aimGoing(() => true);
      expect(takeGoing()).toBeUndefined();
    });
  });
});
