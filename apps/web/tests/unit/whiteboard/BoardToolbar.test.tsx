import { describe, expect, it } from 'vitest';
import { render, screen, within } from '@testing-library/react';
import { BoardToolbar } from '../../../src/whiteboard/BoardToolbar';

/**
 * F1: a whiteboard's toolbar ("Brainstorming: give every Dashboard a whiteboard
 * of its own", issue 1829; *Draw line* and *Show labels* from "Brainstorming:
 * the whiteboard can't show how Items connect", issue 1831). That it sits in one row at a desk and its icons fit
 * a narrow board is the browser walk's (`tests/e2e/whiteboard.test.ts`), since
 * jsdom measures nothing; what it offers is here.
 */
function theToolbar(over: { narrow?: boolean; readOnly?: boolean; toolsIn?: HTMLElement } = {}) {
  const nothing = () => {};
  render(
    <BoardToolbar
      tool="select"
      onTool={nothing}
      grid
      onGrid={nothing}
      zoom={1}
      onZoomIn={nothing}
      onZoomOut={nothing}
      onFit={nothing}
      full={false}
      onFull={nothing}
      narrow={over.narrow ?? false}
      readOnly={over.readOnly ?? false}
      toolsIn={over.toolsIn ?? null}
    />,
  );
}

describe('Whiteboard', () => {
  describe('the toolbar reads Select · Draw box · Draw line, as words on a wide board and icons on a narrow one', () => {
    it.each([
      { situation: 'a wide board', narrow: false, words: ['Select', 'Draw box', 'Draw line'] },
      { situation: 'a narrow board', narrow: true, words: ['', '', ''] },
    ])('on $situation', ({ narrow, words }) => {
      theToolbar({ narrow });
      const tools = screen.getByRole('toolbar', { name: 'Whiteboard tools' });
      const buttons = within(tools).getAllByRole('button').slice(0, 3);
      expect(buttons.map((one) => one.getAttribute('aria-label'))).toEqual(['Select', 'Draw box', 'Draw line']);
      expect(buttons.map((one) => one.textContent)).toEqual(words);
      expect(within(tools).getByRole('button', { name: 'Select' })).toHaveAttribute('aria-pressed', 'true');
    });

    it('offers Show labels beside the tools, pressed while every link names its kind', () => {
      theToolbar();
      expect(within(screen.getByRole('toolbar', { name: 'Whiteboard tools' })).getByRole('button', { name: 'Show labels' })).toHaveAttribute('aria-pressed', 'false');
    });

    // "Whiteboard Panels: the whiteboard is a pane every Dashboard carries…" (issue 1917).
    it('draws the tools in the bar above an opened board, in words however narrow the board, and the zoom on the board', () => {
      const bar = document.body.appendChild(document.createElement('div'));
      theToolbar({ toolsIn: bar, narrow: true });
      const tools = within(bar).getByRole('toolbar', { name: 'Whiteboard tools' });
      expect(within(tools).getAllByRole('button').slice(0, 3).map((one) => one.textContent)).toEqual(['Select', 'Draw box', 'Draw line']);
      expect(within(bar).queryByRole('toolbar', { name: 'Zoom' })).toBeNull();
      expect(screen.getByRole('toolbar', { name: 'Zoom' })).toBeVisible();
      bar.remove();
    });

    it('offers no tools on a board only to look at, and keeps Fit and Full screen', () => {
      theToolbar({ readOnly: true });
      expect(screen.queryByRole('toolbar', { name: 'Whiteboard tools' })).toBeNull();
      const zoom = screen.getByRole('toolbar', { name: 'Zoom' });
      expect(within(zoom).getByRole('button', { name: 'Fit' })).toBeVisible();
      expect(within(zoom).getByRole('button', { name: 'Full screen' })).toBeVisible();
    });
  });
});
