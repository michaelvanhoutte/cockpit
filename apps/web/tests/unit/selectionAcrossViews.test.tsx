import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, render } from '@testing-library/react';
import { dashboardScope, endSelection, keepAcrossSwitch, pickAlone, pickedNow, updateSelection, useHeldTo } from '../../src/selection';

/**
 * F1: the pick of a Dashboard survives the swap between its views ("Whiteboard: an
 * Item picked on a Panel isn't marked on the whiteboard and opening or closing the
 * board drops the pick: keep it picked and focused across both", issue 2025), as
 * the person sees it: the Panels view leaves and the opened whiteboard arrives in
 * one render, and leaving for another Dashboard or for nothing ends it. Which
 * counts end it is decided in tests/unit/selection.test.ts; this holds that the
 * views are wired to it.
 */

const TODAY = dashboardScope('today');
const LATER = dashboardScope('later');

/** A view of one Dashboard that holds its pick while on screen, as the Panels view and the opened whiteboard's column each do. */
function View({ of }: { of: string }) {
  useHeldTo(of);
  return null;
}

describe('Selection', () => {
  describe('a pick survives the Panels view giving way to the opened whiteboard, and ends when no view of its Dashboard is left', () => {
    beforeEach(() => {
      vi.useFakeTimers();
      pickAlone(TODAY, 'ferry');
    });
    afterEach(() => {
      endSelection();
      keepAcrossSwitch(null);
      vi.useRealTimers();
    });

    const settle = () => act(() => vi.advanceTimersByTimeAsync(10));

    it('keeps the pick when the opened whiteboard arrives as the Panels view leaves, and again on the way back', async () => {
      const screen = render(<View of={TODAY} />);

      // Opening: one render swaps the view for the other.
      screen.rerender(<View key="board" of={TODAY} />);
      await settle();
      expect(pickedNow(TODAY).has('ferry')).toBe(true);

      // Closing, or Back: the same swap the other way.
      screen.rerender(<View key="panels" of={TODAY} />);
      await settle();
      expect(pickedNow(TODAY).has('ferry')).toBe(true);
    });

    it('keeps it while either of two views is still on screen', async () => {
      const screen = render(
        <>
          <View of={TODAY} />
          <View of={TODAY} />
        </>,
      );

      screen.rerender(<View of={TODAY} />);
      await settle();

      expect(pickedNow(TODAY).has('ferry')).toBe(true);
    });

    it.each([
      { situation: 'another Dashboard', next: <View of={LATER} /> },
      { situation: 'nothing of the Dashboard, as a Workspace switch or another page leaves it', next: null },
    ])('ends it once the Panels leave for $situation', async ({ next }) => {
      const screen = render(<View of={TODAY} />);

      screen.rerender(<>{next}</>);
      await settle();

      expect(pickedNow(TODAY).size).toBe(0);
    });

    it('keeps it across the Dashboard switch its own drag makes', async () => {
      const screen = render(<View of={TODAY} />);
      keepAcrossSwitch(TODAY);

      screen.rerender(<View of={LATER} />);
      await settle();

      expect(pickedNow(TODAY).has('ferry')).toBe(true);
    });

    it('lets a pick made while the other view is on screen end with that one', async () => {
      const screen = render(<View of={TODAY} />);
      screen.rerender(<View key="board" of={TODAY} />);
      await settle();
      act(() => updateSelection(TODAY, () => ({ picked: new Set(['storm']), reachingFrom: 'storm' })));

      screen.rerender(<></>);
      await settle();

      expect(pickedNow(TODAY).size).toBe(0);
    });
  });
});
