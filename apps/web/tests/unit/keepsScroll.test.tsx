import { describe, expect, it } from 'vitest';
import { fireEvent, render, screen } from '@testing-library/react';
import { useKeepsScroll } from '../../src/keepsScroll';

/**
 * F2: a box that is hidden with `display: none` forgets how far it was
 * scrolled, which the browser does and jsdom does not, so the test forgets it
 * itself where the page is hidden ("Assistant: show Items as cards...", issue
 * 2408). That a real Dashboard comes back where it was is the browser pass.
 */
function Page({ hidden }: { hidden: boolean }) {
  const keeps = useKeepsScroll(hidden);
  return (
    <div onScrollCapture={keeps} className={hidden ? 'hidden' : 'contents'}>
      <div data-testid="list" />
    </div>
  );
}

describe('Assistant', () => {
  describe('what is hidden comes back where it was scrolled to', () => {
    it('puts a scrolled box back once the page is shown again', () => {
      const { rerender } = render(<Page hidden={false} />);
      const list = screen.getByTestId('list');
      let top = 0;
      Object.defineProperty(list, 'scrollTop', { get: () => top, set: (value: number) => void (top = value), configurable: true });

      top = 340;
      fireEvent.scroll(list);
      rerender(<Page hidden />);
      top = 0;
      rerender(<Page hidden={false} />);

      expect(top).toBe(340);
    });

    it('leaves a box that was never scrolled alone, and notes nothing while hidden', () => {
      const { rerender } = render(<Page hidden={false} />);
      const list = screen.getByTestId('list');
      let top = 0;
      Object.defineProperty(list, 'scrollTop', { get: () => top, set: (value: number) => void (top = value), configurable: true });

      rerender(<Page hidden />);
      fireEvent.scroll(list);
      rerender(<Page hidden={false} />);

      expect(top).toBe(0);
    });
  });
});
