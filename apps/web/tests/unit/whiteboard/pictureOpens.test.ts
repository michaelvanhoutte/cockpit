import { describe, expect, it } from 'vitest';
import { opensOnOnePress } from '../../../src/whiteboard/pictureOpens';

/**
 * F1: what opens a whiteboard's still picture is decided by the pointer, never by
 * the window's width ("Whiteboard: an Item picked on a Panel isn't marked on the
 * whiteboard and opening or closing the board drops the pick: keep it picked and
 * focused across both", issue 2025). That the picture is wired to it is
 * apps/web/tests/unit/components/WhiteboardPanel.test.tsx's.
 */
describe('Whiteboard', () => {
  describe('a mouse opens a whiteboard’s picture only by a double-click, and a finger’s tap opens it with one press', () => {
    it.each([
      { situation: 'a finger’s tap', pointer: 'touch', opens: true },
      { situation: 'a mouse click', pointer: 'mouse', opens: false },
      { situation: 'a pen’s click', pointer: 'pen', opens: false },
      { situation: 'a click the browser says no pointer for', pointer: undefined, opens: false },
    ])('with $situation, one press opens it: $opens', ({ pointer, opens }) => {
      expect(opensOnOnePress(pointer)).toBe(opens);
    });
  });
});
