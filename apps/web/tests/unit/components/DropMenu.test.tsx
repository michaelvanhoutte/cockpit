import { describe, expect, it, vi } from 'vitest';
import { render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { DropMenu, Floating } from '../../../src/components/DropMenu';

/**
 * F1: the menu a drop on an Item asks, Child of or Merge into ("Drag to nest: dropping a row on an Item always makes it
 * a child, with no way to merge it instead", issue 2113), is a menu to the keyboard too: it takes the focus as it opens,
 * and the keys it handles are its own, not the list's under it.
 */
describe('Panels', () => {
  describe('the menu asked by a drop on an Item takes the keyboard while it is open', () => {
    const show = (onAnswer = vi.fn()) => {
      render(<DropMenu at={{ x: 10, y: 10 }} name="House repairs" answers={['inside', 'merge']} onAnswer={onAnswer} />);
      return onAnswer;
    };

    it('focuses the first entry as it opens', () => {
      show();

      expect(screen.getByRole('menuitem', { name: 'Child of House repairs' })).toHaveFocus();
    });

    it('moves to Merge into with ArrowDown, back with ArrowUp, and to the ends with End and Home', async () => {
      show();
      const user = userEvent.setup();

      await user.keyboard('{ArrowDown}');
      expect(screen.getByRole('menuitem', { name: 'Merge into House repairs' })).toHaveFocus();
      await user.keyboard('{ArrowUp}');
      expect(screen.getByRole('menuitem', { name: 'Child of House repairs' })).toHaveFocus();
      await user.keyboard('{End}');
      expect(screen.getByRole('menuitem', { name: 'Merge into House repairs' })).toHaveFocus();
      await user.keyboard('{Home}');
      expect(screen.getByRole('menuitem', { name: 'Child of House repairs' })).toHaveFocus();
    });

    it.each([
      { key: '{Enter}', picks: 'inside' },
      { key: ' ', picks: 'inside' },
      { key: '{ArrowDown}{Enter}', picks: 'merge' },
    ])('picks the focused entry once with $key', async ({ key, picks }) => {
      const onAnswer = show();

      await userEvent.setup().keyboard(key);

      expect(onAnswer).toHaveBeenCalledTimes(1);
      expect(onAnswer).toHaveBeenCalledWith(picks);
    });

    it('claims the keys it handles, so a list’s own keys under it stand down', async () => {
      show();
      const seen: boolean[] = [];
      const note = (event: KeyboardEvent) => seen.push(event.defaultPrevented);
      document.addEventListener('keydown', note);

      await userEvent.setup().keyboard('{ArrowDown}');

      document.removeEventListener('keydown', note);
      expect(seen).toEqual([true]);
    });

    it('leaves a field in a menu its own keys, and its focus, as a line’s label has them', async () => {
      const onClose = vi.fn();
      const enters: boolean[] = [];
      render(
        <Floating at={{ x: 10, y: 10 }} label="Line" onClose={onClose}>
          <input aria-label="Label" autoFocus onKeyDown={(event) => enters.push(event.key === 'Enter' && !event.nativeEvent.defaultPrevented)} />
          <button type="button" role="menuitem">Remove</button>
        </Floating>,
      );

      expect(screen.getByLabelText('Label')).toHaveFocus();
      await userEvent.setup().keyboard('{Enter}');

      expect(enters).toEqual([true]);
      expect(screen.getByLabelText('Label')).toHaveFocus();
    });

    it('closes with no answer on Escape', async () => {
      const onAnswer = show();

      await userEvent.setup().keyboard('{Escape}');

      expect(onAnswer).toHaveBeenCalledWith(null);
    });
  });
});
