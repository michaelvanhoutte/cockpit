import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, fireEvent, render, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { useState } from 'react';
import { PanelList } from '../../../src/components/PanelList';
import { readDashboardFilter, writeDashboardFilter } from '../../../src/dashboardFilter';
import type { PanelListing } from '../../../src/panelList';
import type { Reach, ReachWorkspace } from '../../../src/panelReach';
import type { WorkspaceSnapshot } from '@cockpit/shared';
import { DOUBLE_CLICK_GUARD_MS, forgetLanding, liftDoubleClickGuard, useLanding } from '../../../src/landOnItem';
import { takeGoing } from '../../../src/panels/goingTo';
import type { DashboardFilter } from '@cockpit/shared';

/**
 * F1: what the column draws from what it is handed, the keys it holds once G
 * has shown it, and what its controls ask for. Which Panels the board hands it
 * is tests/unit/components/PanelBoard.test.tsx, that the shell draws it and
 * remembers it is tests/unit/pages/Layout.test.tsx, and where a jump lands the
 * page is tests/e2e/dashboards.test.ts, which needs a layout engine.
 */
type Row = [string, number, boolean?][];

/** A bare string stands for a Section of that title. */
function aListing(rows: (Row | string)[], jumpTo = vi.fn(), dashboardId = 'today'): PanelListing {
  return {
    dashboardId,
    jumpTo,
    rows: rows.map((row) =>
      typeof row === 'string'
        ? { section: row }
        : row.map(([title, count, hidden]) => ({ panelId: `id-${title}`, title, count, hidden: hidden ?? false })),
    ),
  };
}

/** A Dashboard's Panels in order; a bare string stands for a Section of that title. */
type Titles = ([string, number, boolean?] | string)[];

/** A Workspace as the list reads it: its Dashboards, each with its Panels. */
function aWorkspace(
  id: string,
  name: string,
  dashboards: [string, string, Titles][],
  over: Partial<ReachWorkspace> = {},
): ReachWorkspace {
  return {
    id,
    name,
    color: '#6f62b5',
    state: 'ready',
    dashboardCount: dashboards.length,
    dashboards: dashboards.map(([dashboardId, dashboardName, titles]) => ({
      id: dashboardId,
      name: dashboardName,
      entries: titles.map((one) =>
        typeof one === 'string'
          ? { section: one }
          : { panelId: `id-${one[0]}`, title: one[0], count: one[1], hidden: one[2] ?? false },
      ),
    })),
    ...over,
  };
}

const WORK = () =>
  aWorkspace('work', 'Work', [
    ['today', 'Today', [['One', 1], ['Two', 2]]],
    ['research', 'Research', [['Papers', 4], ['Notes', 0]]],
  ]);
const HOME = () => aWorkspace('home', 'Home', [['chores', 'Chores', [['Bins', 0]]]]);

function aReach(over: Partial<Reach> = {}): Reach {
  // One Workspace with one Dashboard unless a case wants more to reach.
  return {
    workspaceId: 'today-ws',
    dashboardId: 'today',
    panelsDrawn: true,
    workspaces: [aWorkspace('today-ws', 'Work', [['today', 'Today', [['One', 1]]]])],
    ask: vi.fn(),
    go: vi.fn(),
    ...over,
  };
}

/** Two Workspaces, the first with two Dashboards, standing on Today. */
const wide = (over: Partial<Reach> = {}) => aReach({ workspaceId: 'work', workspaces: [WORK(), HOME()], ...over });

/** The column with its shown-or-hidden held the way the shell holds it. */
function Held({ listing, startsHidden = true, onHide, reach = aReach(), rowWidth = 1200 }: { listing: PanelListing | null; startsHidden?: boolean; onHide?: (hidden: boolean) => void; reach?: Reach; rowWidth?: number }) {
  const [hidden, setHidden] = useState(startsHidden);
  return (
    <PanelList
      listing={listing}
      reach={reach}
      rowWidth={rowWidth}
      collapsed={hidden}
      onCollapse={(next) => {
        onHide?.(next);
        setHidden(next);
      }}
    />
  );
}

const shownList = () => screen.queryByRole('complementary', { name: 'Go to panel' });
const strip = () => screen.queryByRole('button', { name: 'Open Go to panel' });
const search = () => screen.getByRole('searchbox', { name: /^(Search Panels|Go to a Panel in )/ });
const entry = (name: string) => screen.getByRole('button', { name: new RegExp(`^${name}`) });
/** The entry the keys have highlighted, by its title. */
const highlighted = () =>
  within(shownList()!)
    .queryAllByRole('button')
    .filter((button) => button.hasAttribute('data-current'))
    .map((button) => button.textContent);

let scroller: HTMLElement;

beforeEach(() => {
  scroller = document.body.appendChild(document.createElement('div'));
  scroller.setAttribute('data-drag-scroll', 'dashboard');
  scroller.scrollTop = 120;
  localStorage.clear();
});
afterEach(() => {
  scroller.remove();
  liftDoubleClickGuard();
});

const three = (jumpTo = vi.fn()) => aListing([[['One', 1], ['Two', 2]], [['Three', 3]]], jumpTo);

/** What is waiting to be landed on, as the board that draws the row would read it. */
const Probe = () => {
  const waiting = useLanding();
  return <output data-testid="landing">{waiting ? JSON.stringify({ item: waiting.itemId, place: waiting.place, focus: waiting.focus, open: waiting.open }) : ''}</output>;
};
/** The row of the Dashboard that slides under the pointer once the column hides, and what reaches it. */
const reached = vi.fn();
beforeEach(() => reached.mockClear());
const Under = () => (
  <ul>
    <li
      data-testid="under"
      onMouseDown={() => reached('mousedown')}
      onPointerDown={() => reached('pointerdown')}
      onClick={() => reached('click')}
      onDoubleClick={() => reached('dblclick')}
    >
      Slid under the pointer
    </li>
  </ul>
);
const shownOver = (reach: Reach, listing = aListing([[['One', 1]]])) => (
  <>
    <Held listing={listing} reach={reach} />
    <Probe />
    <Under />
  </>
);
/** The second press, click and double-click of a double-click, landing where the pointer now is. */
const secondClick = (detail = 2) => {
  const under = screen.getByTestId('under');
  fireEvent.mouseDown(under, { detail });
  fireEvent.mouseUp(under, { detail });
  fireEvent.click(under, { detail });
  fireEvent.doubleClick(under, { detail });
};

describe('Dashboards', () => {
  describe('a double-click on a Panel goes to it and nothing more, and never reaches the row that slides under the pointer', () => {
    afterEach(() => act(() => forgetLanding()));

    it('jumps to the Panel, hides the column and asks for no form', () => {
      const jumpTo = vi.fn();
      render(shownOver(aReach(), three(jumpTo)));

      fireEvent.keyDown(document, { key: 'g' });
      fireEvent.click(entry('Two'), { detail: 1 });
      secondClick();

      expect(jumpTo).toHaveBeenCalledOnce();
      expect(jumpTo).toHaveBeenCalledWith('id-Two');
      expect(shownList()).toBeNull();
      expect(screen.getByTestId('landing')).toHaveTextContent('');
      expect(reached).not.toHaveBeenCalled();
    });

    it('lets a fresh click on a row through once the double-click interval has passed', async () => {
      render(shownOver(aReach(), three()));
      fireEvent.keyDown(document, { key: 'g' });
      vi.useFakeTimers();
      fireEvent.click(entry('Two'), { detail: 1 });

      act(() => vi.advanceTimersByTime(DOUBLE_CLICK_GUARD_MS + 50));
      vi.useRealTimers();
      fireEvent.click(screen.getByTestId('under'), { detail: 1 });

      expect(reached).toHaveBeenCalledWith('click');
    });
  });
});

describe('Dashboards', () => {
  describe('the column is Go to panel, with a strip when hidden, and both controls name G', () => {
    it('hides from » and shows from the strip, both saying G', async () => {
      const user = userEvent.setup();
      const onHide = vi.fn();
      render(<Held listing={three()} startsHidden={false} onHide={onHide} />);

      const hide = screen.getByRole('button', { name: 'Hide Go to panel' });
      expect(hide).toHaveAttribute('title', 'Hide Go to panel (G)');
      expect(screen.getByRole('heading', { name: 'Go to panel' })).toBeInTheDocument();
      await user.click(hide);
      expect(onHide).toHaveBeenLastCalledWith(true);

      expect(strip()).toHaveAttribute('title', 'Go to panel (G)');
      expect(strip()).toHaveTextContent('Go to panel');
      expect(strip()).toHaveTextContent('G');
      expect(strip()).not.toHaveTextContent('⇧');
      await user.click(strip()!);
      expect(onHide).toHaveBeenLastCalledWith(false);
      expect(shownList()).not.toBeNull();
    });

    it('names its keys in a legend at its foot', () => {
      render(<Held listing={three()} startsHidden={false} />);

      expect(shownList()).toHaveTextContent('Enter');
      expect(shownList()).toHaveTextContent('Esc');
      expect(shownList()).toHaveTextContent('G Panels · F Items');
      expect(shownList()).not.toHaveTextContent('⇧');
      expect(shownList()).not.toHaveTextContent('Space');
      expect(shownList()).not.toHaveTextContent('1 2 3');
    });

    it('wears the attribute that earns a mouse click the shortcut tip', () => {
      const { unmount } = render(<Held listing={three()} startsHidden={false} />);
      expect(screen.getByRole('button', { name: 'Hide Go to panel' })).toHaveAttribute('data-shortcut-tip', 'panels');
      unmount();
      render(<Held listing={three()} />);
      expect(strip()).toHaveAttribute('data-shortcut-tip', 'panels');
    });
  });

  describe('G shows Go to panel on the Workspace with the cursor in the box, and G again hides it', () => {
    const chosen = () =>
      within(screen.getByRole('group', { name: 'Search in' }))
        .getAllByRole('button')
        .filter((button) => button.getAttribute('aria-pressed') === 'true')
        .map((button) => button.textContent);

    it.each([
      { situation: 'several Workspaces', reach: wide() },
      { situation: 'one Workspace', reach: aReach() },
    ])('shows it for $situation with the cursor in the box and nothing highlighted', async ({ reach }) => {
      const user = userEvent.setup();
      render(<Held listing={three()} reach={reach} />);

      await user.keyboard('g');

      expect(shownList()).not.toBeNull();
      expect(search()).toHaveFocus();
      expect(highlighted()).toEqual([]);
    });

    it('offers Workspace and All with several Workspaces, Workspace chosen, and no scope row with one', async () => {
      const user = userEvent.setup();
      const { unmount } = render(<Held listing={three()} reach={wide()} />);
      await user.keyboard('g');
      expect(within(screen.getByRole('group', { name: 'Search in' })).getAllByRole('button').map((button) => button.textContent)).toEqual(['Workspace', 'All']);
      expect(chosen()).toEqual(['Workspace']);
      unmount();

      render(<Held listing={three()} reach={aReach()} />);
      await user.keyboard('g');
      expect(screen.queryByRole('group', { name: 'Search in' })).toBeNull();
    });

    it('hides on G from the page, and ignores P', async () => {
      const user = userEvent.setup();
      render(<Held listing={three()} reach={wide()} />);

      await user.keyboard('p');
      expect(shownList()).toBeNull();

      await user.keyboard('g');
      expect(shownList()).not.toBeNull();
      await user.click(document.body);
      await user.keyboard('g');
      expect(shownList()).toBeNull();
    });

    it('opens nothing on Shift+G, and keeps an open column as it is', async () => {
      const user = userEvent.setup();
      render(<Held listing={three()} reach={wide()} />);

      await user.keyboard('{Shift>}G{/Shift}');
      expect(shownList()).toBeNull();

      await user.keyboard('g');
      await user.click(document.body);
      await user.keyboard('{Shift>}G{/Shift}');
      expect(shownList()).not.toBeNull();
      expect(chosen()).toEqual(['Workspace']);
    });

    it('switches to Find item on F from the page, keeping what was typed, and back on G', async () => {
      const user = userEvent.setup();
      const reach = wide();
      render(<Held listing={three()} reach={reach} />);
      await user.keyboard('g');
      await user.keyboard('adm');
      await user.click(document.body);

      await user.keyboard('f');

      expect(screen.getByRole('heading', { name: 'Find item' })).toBeInTheDocument();
      expect(screen.getByRole('searchbox')).toHaveValue('adm');
      expect(screen.getByRole('searchbox')).toHaveFocus();

      await user.click(document.body);
      await user.keyboard('g');
      expect(screen.getByRole('heading', { name: 'Go to panel' })).toBeInTheDocument();
      expect(search()).toHaveValue('adm');
      expect(chosen()).toEqual(['Workspace']);
    });

    it('takes G and Shift+G as letters in the box, and the column stays open', async () => {
      const user = userEvent.setup();
      render(<Held listing={aListing([[['Budget', 1], ['Other', 2]]])} reach={wide()} />);
      await user.keyboard('g');

      await user.keyboard('gG');

      expect(search()).toHaveValue('gG');
      expect(shownList()).not.toBeNull();
      expect(chosen()).toEqual(['Workspace']);
    });

    it.each([
      { situation: 'typing in a field elsewhere', keys: 'g', field: true },
      { situation: 'a window open over the page', keys: 'g', field: false, dialog: true },
      { situation: 'Ctrl held', keys: '{Control>}g{/Control}', field: false },
      { situation: 'Alt held', keys: '{Alt>}g{/Alt}', field: false },
      { situation: '⌘ held', keys: '{Meta>}g{/Meta}', field: false },
    ])('does nothing for $situation', async ({ keys, field, dialog }) => {
      const user = userEvent.setup();
      render(
        <>
          <input aria-label="A box" />
          <Held listing={three()} />
        </>,
      );
      const covering = dialog ? document.body.appendChild(document.createElement('div')) : null;
      covering?.setAttribute('role', 'dialog');
      if (field) await user.click(screen.getByRole('textbox', { name: 'A box' }));

      await user.keyboard(keys);
      covering?.remove();

      expect(shownList()).toBeNull();
    });

    it('puts the cursor in the box on a click on the column outside its controls, so 1, 2 and 3 are letters and no scope', async () => {
      const user = userEvent.setup();
      render(<Held listing={three()} reach={wide()} startsHidden={false} />);
      await user.click(shownList()!.querySelector('[tabindex="-1"]') as HTMLElement);

      expect(search()).toHaveFocus();
      await user.keyboard('123');

      expect(chosen()).toEqual(['Workspace']);
      expect(search()).toHaveValue('123');
    });
  });

  describe('typing narrows the list at once, ↓ starts the highlight, and Enter takes the highlight or the top match', () => {
    it('highlights the first entry on the first ↓, then ↓ and ↑ move it and ask the board to jump', async () => {
      const user = userEvent.setup();
      const jumpTo = vi.fn();
      render(<Held listing={three(jumpTo)} />);

      await user.keyboard('g');
      expect(highlighted()).toEqual([]);
      expect(jumpTo).not.toHaveBeenCalled();

      await user.keyboard('{ArrowDown}');
      expect(highlighted()).toEqual(['One1']);
      expect(jumpTo).toHaveBeenLastCalledWith('id-One');

      await user.keyboard('{ArrowDown}{ArrowDown}');
      expect(highlighted()).toEqual(['Three3']);
      expect(jumpTo).toHaveBeenLastCalledWith('id-Three');

      await user.keyboard('{ArrowUp}');
      expect(highlighted()).toEqual(['Two2']);
      expect(jumpTo).toHaveBeenLastCalledWith('id-Two');
    });

    it.each([
      { situation: '↑ with nothing highlighted', keys: '{ArrowUp}', stays: [] },
      { situation: '↑ on the first', keys: '{ArrowDown}{ArrowUp}', stays: ['One1'] },
      { situation: '↓ on the last', keys: '{ArrowDown}{ArrowDown}{ArrowDown}{ArrowDown}', stays: ['Three3'] },
    ])('$situation stays where it is', async ({ keys, stays }) => {
      const user = userEvent.setup();
      render(<Held listing={three()} />);

      await user.keyboard('g');
      await user.keyboard(keys);

      expect(highlighted()).toEqual(stays);
    });

    it('goes to the top match on Enter with nothing highlighted, and ends the mode, hiding the column', async () => {
      const user = userEvent.setup();
      const jumpTo = vi.fn();
      render(<Held listing={three(jumpTo)} />);

      await user.keyboard('g');
      await user.keyboard('tw{Enter}');

      expect(jumpTo).toHaveBeenCalledExactlyOnceWith('id-Two');
      expect(shownList()).toBeNull();
    });

    it('goes to the highlighted Panel on Enter, not the top match', async () => {
      const user = userEvent.setup();
      const jumpTo = vi.fn();
      render(<Held listing={aListing([[['Admin', 1], ['Adm two', 2], ['Other', 3]]], jumpTo)} />);

      await user.keyboard('g');
      await user.keyboard('adm{ArrowDown}{ArrowDown}');
      jumpTo.mockClear();
      await user.keyboard('{Enter}');

      expect(jumpTo).toHaveBeenCalledExactlyOnceWith('id-Adm two');
    });

    it('does nothing on Enter where nothing matches, and the column stays', async () => {
      const user = userEvent.setup();
      const jumpTo = vi.fn();
      render(<Held listing={three(jumpTo)} />);

      await user.keyboard('g');
      await user.keyboard('zzz{Enter}');

      expect(jumpTo).not.toHaveBeenCalled();
      expect(shownList()).not.toBeNull();
    });

    it('takes a Space in the box as a space in the search', async () => {
      const user = userEvent.setup();
      render(<Held listing={aListing([[['Big one', 1], ['Bigger', 2]]])} />);

      await user.keyboard('g');
      await user.keyboard('big o');

      expect(search()).toHaveValue('big o');
      expect(screen.getAllByRole('listitem').map((row) => row.textContent)).toEqual(['Big one1']);
    });

    it.each([
      { situation: 'a click', hidden: false },
      { situation: 'a click on a column G showed', hidden: true },
    ])('goes to the Panel $situation names, hides the column and leaves the screen there', async ({ hidden }) => {
      const user = userEvent.setup();
      const jumpTo = vi.fn();
      render(<Held listing={three(jumpTo)} startsHidden={hidden} />);

      if (hidden) await user.keyboard('g');
      await user.click(entry('Three'));

      expect(jumpTo).toHaveBeenCalledExactlyOnceWith('id-Three');
      expect(shownList()).toBeNull();
    });

    it('hides the column that the strip opened on Enter', async () => {
      const user = userEvent.setup();
      const jumpTo = vi.fn();
      render(<Held listing={three(jumpTo)} />);

      await user.click(strip()!);
      await user.click(search());
      await user.keyboard('thr{Enter}');

      expect(jumpTo).toHaveBeenCalledExactlyOnceWith('id-Three');
      expect(shownList()).toBeNull();
    });

    it('scrolls a highlighted entry below the list’s fold into view', async () => {
      const user = userEvent.setup();
      const scrollIntoView = vi.fn();
      Element.prototype.scrollIntoView = scrollIntoView;
      try {
        render(<Held listing={three()} />);

        await user.keyboard('g{ArrowDown}{ArrowDown}');

        expect(scrollIntoView).toHaveBeenLastCalledWith({ block: 'nearest' });
        expect(scrollIntoView.mock.contexts.at(-1)).toBe(entry('Two'));
      } finally {
        // @ts-expect-error jsdom has none; this put it back as it was.
        delete Element.prototype.scrollIntoView;
      }
    });
  });

  describe('the search narrows the list by Panel name', () => {
    it('narrows as you type in any capitalisation, with nothing highlighted until ↓', async () => {
      const user = userEvent.setup();
      render(<Held listing={three()} />);
      await user.keyboard('g');

      await user.keyboard('TH');

      expect(screen.getAllByRole('button').map((button) => button.textContent)).toContain('Three3');
      expect(screen.queryByRole('button', { name: /^One/ })).toBeNull();
      expect(screen.queryByRole('button', { name: /^Two/ })).toBeNull();
      expect(highlighted()).toEqual([]);
      await user.keyboard('{ArrowDown}');
      expect(highlighted()).toEqual(['Three3']);
    });

    it('says so when nothing matches', async () => {
      const user = userEvent.setup();
      render(<Held listing={three()} />);

      await user.keyboard('g');
      await user.keyboard('zzz');

      expect(screen.getByText('No Panel matches.')).toBeInTheDocument();
    });

    it('starts every G with an empty search, whatever was left in the box', async () => {
      const user = userEvent.setup();
      render(<Held listing={three()} />);
      await user.keyboard('g');
      await user.keyboard('tw');
      await user.click(document.body);
      expect(search()).toHaveValue('tw');

      await user.keyboard('g');
      await user.keyboard('g');

      expect(search()).toHaveValue('');
      expect(screen.getByRole('button', { name: /^One/ })).toBeInTheDocument();
    });

    it('keeps the text and the scope when the box is clicked into again', async () => {
      const user = userEvent.setup();
      render(<Held listing={three()} reach={wide()} />);
      await user.keyboard('g');
      await user.click(screen.getByRole('button', { name: 'All' }));
      await user.keyboard('pap');
      await user.click(document.body);

      await user.click(search());

      expect(search()).toHaveValue('pap');
      expect(screen.getByRole('button', { name: 'All' })).toHaveAttribute('aria-pressed', 'true');
    });
  });

  describe('Esc puts the Dashboard back where the mode began and hides the column, whatever opened it', () => {
    /** A board whose jump moves the scroller, as the real one does. */
    const jumping = () => three(vi.fn(() => void (scroller.scrollTop = 900)));

    it('restores the scroll from before G and hides the column on Esc from the box, after moving about', async () => {
      const user = userEvent.setup();
      render(<Held listing={jumping()} />);

      await user.keyboard('g{ArrowDown}{ArrowDown}');
      expect(scroller.scrollTop).toBe(900);
      await user.keyboard('{Escape}');

      expect(scroller.scrollTop).toBe(120);
      expect(shownList()).toBeNull();
    });

    it('restores the scroll and hides a column opened with «, clicked into, on Esc', async () => {
      const user = userEvent.setup();
      render(<Held listing={jumping()} startsHidden={false} />);

      await user.click(shownList()!.querySelector('[tabindex="-1"]') as HTMLElement);
      await user.keyboard('{ArrowDown}');
      expect(scroller.scrollTop).toBe(900);
      await user.keyboard('{Escape}');

      expect(scroller.scrollTop).toBe(120);
      expect(shownList()).toBeNull();
    });

    it('hides the column on Esc, and clears the search for the next time', async () => {
      const user = userEvent.setup();
      render(<Held listing={jumping()} startsHidden={false} />);
      await user.click(search());
      await user.keyboard('tw');

      await user.keyboard('{Escape}');
      expect(shownList()).toBeNull();

      await user.click(strip()!);
      expect(search()).toHaveValue('');
    });
  });


  describe('a Panel the Dashboard filter hides is listed, and going to it clears the filter', () => {
    const filter: DashboardFilter = { ...readDashboardFilter(undefined, 'today'), text: 'vat' };
    const withAHiddenOne = (jumpTo = vi.fn()) =>
      aListing([[['Drawn', 2], ['Hidden', 0, true]]], jumpTo);

    it('draws the hidden entry faint, marked filtered, and counted with the rest', () => {
      render(<Held listing={withAHiddenOne()} startsHidden={false} />);

      expect(entry('Hidden')).toHaveTextContent('filtered');
      expect(entry('Hidden')).not.toHaveTextContent('0');
      expect(entry('Hidden').className).toContain('text-ink-faint');
      expect(entry('Drawn')).not.toHaveTextContent('filtered');
    });

    it('clears the filter on Enter, and jumps once the board draws the Panel', async () => {
      const user = userEvent.setup();
      writeDashboardFilter(localStorage, 'today', filter);
      const jumpTo = vi.fn();
      const { rerender } = render(<Held listing={withAHiddenOne(jumpTo)} />);
      await user.keyboard('g{ArrowDown}{ArrowDown}');
      expect(jumpTo).not.toHaveBeenCalledWith('id-Hidden');
      jumpTo.mockClear();

      await user.keyboard('{Enter}');

      expect(readDashboardFilter(localStorage, 'today').text).toBe('');
      expect(jumpTo).not.toHaveBeenCalled();
      rerender(<Held listing={aListing([[['Drawn', 2], ['Hidden', 5]]], jumpTo)} startsHidden={false} />);
      expect(jumpTo).toHaveBeenCalledExactlyOnceWith('id-Hidden');
    });

    it('drops a pending jump when the mode begins again', async () => {
      const user = userEvent.setup();
      writeDashboardFilter(localStorage, 'today', filter);
      const jumpTo = vi.fn();
      const { rerender } = render(<Held listing={withAHiddenOne(jumpTo)} />);
      await user.keyboard('g{ArrowDown}{ArrowDown}{Enter}');
      jumpTo.mockClear();

      await user.keyboard('g');
      rerender(<Held listing={aListing([[['Drawn', 2], ['Hidden', 5]]], jumpTo)} startsHidden={false} />);

      expect(jumpTo).not.toHaveBeenCalled();
    });

    it('keeps the filter on Enter on a Panel that is drawn', async () => {
      const user = userEvent.setup();
      writeDashboardFilter(localStorage, 'today', filter);
      const jumpTo = vi.fn();
      render(<Held listing={withAHiddenOne(jumpTo)} />);

      await user.keyboard('g{Enter}');

      expect(jumpTo).toHaveBeenCalledExactlyOnceWith('id-Drawn');
      expect(readDashboardFilter(localStorage, 'today').text).toBe('vat');
    });
  });

  describe('the column draws what the board hands it, a row at a time', () => {
    it('lists the entries under this Dashboard’s heading, each with its count', () => {
      render(<Held listing={aListing([[['One', 3]], [['Two', 0], ['Notes', 0]], [['Three', 12]]])} startsHidden={false} />);

      expect(screen.getByRole('heading', { name: 'Today' })).toBeInTheDocument();
      expect(screen.getAllByRole('listitem').map((row) => row.textContent)).toEqual(['One3', 'Two0', 'Notes0', 'Three12']);
    });

    it('says there are none in a Workspace with no Panels, and nothing before the board has been read', () => {
      const { unmount } = render(<Held listing={aListing([])} startsHidden={false} />);
      expect(screen.getByText('No Panels in this Workspace.')).toBeInTheDocument();
      unmount();

      render(<Held listing={null} startsHidden={false} />);
      expect(screen.queryByText('No Panels in this Workspace.')).toBeNull();
      expect(screen.queryByText('No Panel matches.')).toBeNull();
    });

    it('draws no heading on a Dashboard of Sections alone, which has no Panel to go to', () => {
      render(<Held listing={aListing(['Alpha', 'Beta'])} startsHidden={false} />);

      expect(screen.getByText('No Panels in this Workspace.')).toBeInTheDocument();
      expect(screen.queryByText('Alpha')).toBeNull();
      expect(screen.queryByText('Beta')).toBeNull();
    });

    it('cuts a long name short', () => {
      render(<Held listing={aListing([[['A name so long that it would never fit in a column of this width', 1]]])} startsHidden={false} />);

      expect(screen.getByText('A name so long that it would never fit in a column of this width').className).toContain('truncate');
    });
  });

  describe('an entry in the column cannot be picked up, so dragging on the board is the one way to rearrange', () => {
    it('draws no entry draggable and none with a grab cursor', () => {
      render(<Held listing={three()} startsHidden={false} />);

      for (const item of screen.getAllByRole('listitem')) {
        expect(item.getAttribute('draggable')).not.toBe('true');
        expect(within(item).getByRole('button').className).not.toContain('cursor-grab');
      }
    });
  });

  describe('Go to panel searches the Workspace or every Workspace, and the screen follows the highlight', () => {
    const todays = (jumpTo = vi.fn()) => aListing([[['One', 1], ['Two', 2]]], jumpTo);
    const researchs = (jumpTo = vi.fn(), hiddenPapers = false) =>
      aListing([[['Papers', 4, hiddenPapers], ['Notes', 0]]], jumpTo, 'research');
    const pressed = () =>
      within(screen.getByRole('group', { name: 'Search in' }))
        .getAllByRole('button')
        .filter((button) => button.getAttribute('aria-pressed') === 'true')
        .map((button) => button.textContent);
    const headings = (level: number) =>
      screen.queryAllByRole('heading', { level }).map((heading) => heading.textContent);
    const calls = (go: Reach['go']) => vi.mocked(go).mock.calls.map(([to, how]) => [to.dashboardId, how]);
    /** G, then a click on All: the one scope with no key of its own. */
    const openAll = async (user: ReturnType<typeof userEvent.setup>) => {
      await user.keyboard('g');
      await user.click(screen.getByRole('button', { name: 'All' }));
    };

    describe('Workspace is chosen whenever the column opens, and All by a click', () => {
      it('shows the chosen scope on the switch, asks the reach to read it, and starts every G on Workspace', async () => {
        const user = userEvent.setup();
        const reach = wide();
        render(<Held listing={todays()} reach={reach} />);

        await user.keyboard('g');
        expect(pressed()).toEqual(['Workspace']);
        expect(headings(4)).toEqual(['Today', 'Research']);
        expect(reach.ask).toHaveBeenLastCalledWith('workspace');
        await user.click(screen.getByRole('button', { name: 'All' }));
        expect(pressed()).toEqual(['All']);
        expect(reach.ask).toHaveBeenLastCalledWith('all');

        await user.keyboard('{Escape}');
        await user.keyboard('g');
        expect(pressed()).toEqual(['Workspace']);
        expect(reach.ask).toHaveBeenLastCalledWith('workspace');

        await user.click(screen.getByRole('button', { name: 'All' }));
        await user.keyboard('{Enter}');
        await user.keyboard('g');
        expect(pressed()).toEqual(['Workspace']);
        expect(reach.ask).toHaveBeenLastCalledWith('workspace');
      });

      it('stops asking for other Workspaces once the column is hidden from its own button', async () => {
        const user = userEvent.setup();
        const reach = wide();
        render(<Held listing={todays()} reach={reach} />);
        await openAll(user);
        expect(reach.ask).toHaveBeenLastCalledWith('all');

        await user.click(screen.getByRole('button', { name: 'Hide Go to panel' }));
        expect(reach.ask).toHaveBeenLastCalledWith('none');
      });

      it('chooses the scope from a click and the box keeps the keys', async () => {
        const user = userEvent.setup();
        render(<Held listing={todays()} reach={wide()} />);
        await user.keyboard('g');

        await user.click(screen.getByRole('button', { name: 'All' }));
        expect(pressed()).toEqual(['All']);
        expect(search()).toHaveFocus();
        await user.keyboard('{ArrowDown}');

        expect(highlighted()).toEqual(['One1']);
      });

      it('names no key in its tooltips, since neither scope has one', () => {
        render(<Held listing={todays()} reach={wide()} startsHidden={false} />);

        expect(screen.queryByRole('button', { name: 'Dashboard' })).toBeNull();
        expect(screen.getByRole('button', { name: 'Workspace' })).toHaveAttribute('title', 'Search every Dashboard of Work');
        expect(screen.getByRole('button', { name: 'All' })).toHaveAttribute('title', 'Search every Workspace');
      });
    });

    describe('Workspace lists this Dashboard first, then the others in tab order, and All groups by Workspace above that', () => {
      it('puts the Dashboard the screen is on first under its own heading, then the others, in Workspace', async () => {
        const user = userEvent.setup();
        const reach = wide({
          dashboardId: 'research',
          workspaces: [
            aWorkspace('work', 'Work', [
              ['today', 'Today', [['One', 1]]],
              ['research', 'Research', [['Papers', 4]]],
              ['later', 'Later', [['Soon', 0]]],
            ]),
            HOME(),
          ],
        });
        render(<Held listing={aListing([[['Papers', 4]]], vi.fn(), 'research')} reach={reach} />);
        await user.keyboard('g');

        expect(headings(4)).toEqual(['Research', 'Today', 'Later']);
        expect(within(shownList()!).getAllByRole('listitem').map((row) => row.textContent)).toEqual(['Papers4', 'One1', 'Soon0']);
      });

      it('keeps the list in the order it opened with while the screen follows the highlight onto another Dashboard', async () => {
        const user = userEvent.setup();
        const reach = wide();
        const { rerender } = render(<Held listing={todays()} reach={reach} />);
        await user.keyboard('g{ArrowDown}{ArrowDown}{ArrowDown}');
        expect(highlighted()).toEqual(['Papers4']);

        // The router has put the screen on Research, its board now the one publishing.
        rerender(<Held listing={researchs()} reach={{ ...reach, dashboardId: 'research' }} />);

        expect(headings(4)).toEqual(['Today', 'Research']);
        expect(highlighted()).toEqual(['Papers4']);
      });

      it('keeps the highlight in this Dashboard’s Panels before another Dashboard’s, the screen staying on it', async () => {
        const user = userEvent.setup();
        const reach = wide();
        const jumpTo = vi.fn();
        render(<Held listing={todays(jumpTo)} reach={reach} />);
        await user.keyboard('g{ArrowDown}');

        expect(highlighted()).toEqual(['One1']);
        expect(jumpTo).toHaveBeenLastCalledWith('id-One');
        expect(reach.go).not.toHaveBeenCalled();
      });

      it('draws a pinned heading per Dashboard over its indented Panels, in Workspace', async () => {
        const user = userEvent.setup();
        render(<Held listing={todays()} reach={wide()} />);
        await user.keyboard('g');

        expect(headings(4)).toEqual(['Today', 'Research']);
        expect(headings(3)).toEqual([]);
        const research = screen.getByRole('heading', { name: 'Research' });
        expect(research.className).toContain('sticky');
        expect(research.closest('li')).toBeNull();
        expect(
          within(research.nextElementSibling as HTMLElement)
            .getAllByRole('button')
            .map((b) => b.textContent),
        ).toEqual(['Papers4', 'Notes0']);
      });

      it('draws a pinned heading per Workspace with its colour, above its Dashboards, in All', async () => {
        const user = userEvent.setup();
        render(<Held listing={todays()} reach={wide()} />);
        await openAll(user);

        expect(headings(3)).toEqual(['Work', 'Home']);
        expect(headings(4)).toEqual(['Today', 'Research', 'Chores']);
        const work = screen.getByRole('heading', { name: 'Work' });
        expect(work.className).toContain('sticky');
        expect(work.className).toContain('uppercase');
        expect(work.firstElementChild).toHaveStyle({ backgroundColor: '#6f62b5' });
        expect(entry('Bins')).toHaveTextContent('0');
        expect(entry('Notes')).toHaveTextContent(/^Notes0$/);
      });
    });

    describe('the search matches a name at every level of the scope', () => {
      it.each([
        { situation: 'a Dashboard’s name in Workspace', open: 'g', typed: 'research', shown: ['Papers4', 'Notes0'] },
        { situation: 'a Workspace’s name in All', open: 'all', typed: 'home', shown: ['Bins0'] },
        { situation: 'a Panel’s own name in All', open: 'all', typed: 'papers', shown: ['Papers4'] },
      ])('keeps every Panel under $situation', async ({ open, typed, shown }) => {
        const user = userEvent.setup();
        render(<Held listing={todays()} reach={wide()} />);
        if (open === 'all') await openAll(user);
        else await user.keyboard(open);

        await user.keyboard(typed);

        expect(
          within(shownList()!)
            .getAllByRole('listitem')
            .map((row) => row.textContent),
        ).toEqual(shown);
      });

      it('names the Workspace when nothing matches with several Workspaces, and not in All or with one', async () => {
        const user = userEvent.setup();
        const { unmount } = render(<Held listing={todays()} reach={wide()} />);
        await user.keyboard('g');
        await user.keyboard('day');
        expect(screen.queryByText('No Panel in Work matches "day"')).toBeNull();
        await user.keyboard('x');
        expect(screen.getByText('No Panel in Work matches "dayx"')).toBeInTheDocument();
        await user.click(screen.getByRole('button', { name: 'All' }));
        expect(screen.getByText('No Panel matches.')).toBeInTheDocument();
        unmount();

        render(<Held listing={todays()} reach={aReach()} />);
        await user.keyboard('g');
        await user.keyboard('zzz');
        expect(screen.getByText('No Panel matches.')).toBeInTheDocument();
      });

      it('names the Workspace in the box with several Workspaces, and not in All or with one', async () => {
        const user = userEvent.setup();
        const { unmount } = render(<Held listing={todays()} reach={wide()} />);
        await user.keyboard('g');
        expect(search()).toHaveAttribute('placeholder', 'Go to a Panel in Work');
        await user.click(screen.getByRole('button', { name: 'All' }));
        expect(search()).toHaveAttribute('placeholder', 'Search Panels');
        unmount();

        render(<Held listing={todays()} reach={aReach()} />);
        await user.keyboard('g');
        expect(search()).toHaveAttribute('placeholder', 'Search Panels');
      });
    });

    describe('the screen follows the highlight, and Esc puts it back', () => {
      it('shows the other Dashboard on a move onto its Panel, adding one history entry, and jumps once its board draws', async () => {
        const user = userEvent.setup();
        const reach = wide();
        const jumpTo = vi.fn();
        const { rerender } = render(<Held listing={todays()} reach={reach} />);

        await user.keyboard('g{ArrowDown}{ArrowDown}{ArrowDown}');

        expect(highlighted()).toEqual(['Papers4']);
        expect(calls(reach.go)).toEqual([['research', 'push']]);
        expect(jumpTo).not.toHaveBeenCalled();
        rerender(<Held listing={researchs(jumpTo)} reach={reach} />);
        expect(jumpTo).toHaveBeenCalledExactlyOnceWith('id-Papers');
      });

      it('replaces that entry on every move after, across Workspaces too', async () => {
        const user = userEvent.setup();
        const reach = wide();
        render(<Held listing={todays()} reach={reach} />);

        await openAll(user);
        await user.keyboard('{ArrowDown}{ArrowDown}{ArrowDown}{ArrowDown}{ArrowDown}');

        expect(highlighted()).toEqual(['Bins0']);
        // Papers to Notes stays on Research, which moves nothing.
        expect(calls(reach.go)).toEqual([
          ['research', 'push'],
          ['chores', 'replace'],
        ]);
        expect(vi.mocked(reach.go).mock.calls.at(-1)![0]).toMatchObject({ workspaceId: 'home' });
      });

      it('jumps at once on a move within the Dashboard now shown', async () => {
        const user = userEvent.setup();
        const reach = wide({
          dashboardId: 'research',
          workspaces: [
            aWorkspace('work', 'Work', [
              ['research', 'Research', [['Papers', 4], ['Notes', 0]]],
              ['today', 'Today', [['One', 1]]],
            ]),
            HOME(),
          ],
        });
        const jumpTo = vi.fn();
        render(<Held listing={researchs(jumpTo)} reach={reach} />);

        await user.keyboard('g');
        await user.keyboard('{ArrowDown}{ArrowDown}');

        expect(jumpTo).toHaveBeenLastCalledWith('id-Notes');
        expect(reach.go).not.toHaveBeenCalled();
      });

      it('puts the starting Dashboard and its scroll back on Esc after crossing, and adds nothing', async () => {
        const user = userEvent.setup();
        const reach = wide();
        const { rerender } = render(<Held listing={todays()} reach={reach} />);
        await user.keyboard('g{ArrowDown}{ArrowDown}{ArrowDown}');
        rerender(<Held listing={researchs()} reach={reach} />);
        scroller.scrollTop = 900;

        await user.keyboard('{Escape}');

        expect(calls(reach.go)).toEqual([['research', 'push'], ['today', 'back']]);
        expect(shownList()).toBeNull();
        expect(scroller.scrollTop).toBe(900);
        rerender(<Held listing={todays()} reach={reach} />);
        expect(scroller.scrollTop).toBe(120);
      });

      it('stays on the Panel on Enter after crossing, with the one entry added and the mode ended', async () => {
        const user = userEvent.setup();
        const reach = wide();
        const jumpTo = vi.fn();
        const { rerender } = render(<Held listing={todays()} reach={reach} />);
        await user.keyboard('g{ArrowDown}{ArrowDown}{ArrowDown}');

        await user.keyboard('{Enter}');
        rerender(<Held listing={researchs(jumpTo)} reach={reach} />);

        expect(calls(reach.go)).toEqual([['research', 'push']]);
        expect(shownList()).toBeNull();
        expect(jumpTo).toHaveBeenCalledExactlyOnceWith('id-Papers');
      });

      it('goes back over the added entry on Enter at a Panel of the Dashboard G was pressed on', async () => {
        const user = userEvent.setup();
        const reach = wide();
        render(<Held listing={todays()} reach={reach} />);

        await user.keyboard('g{ArrowDown}{ArrowDown}{ArrowDown}{ArrowUp}{Enter}');

        expect(calls(reach.go)).toEqual([['research', 'push'], ['today', 'replace'], ['today', 'back']]);
      });

      it('goes to the Dashboard from one of its whiteboards opened over its Panels, and jumps once its board draws', async () => {
        const user = userEvent.setup();
        const reach = wide({ panelsDrawn: false });
        const jumpTo = vi.fn();
        const { rerender } = render(<Held listing={null} reach={reach} />);

        await user.keyboard('g{ArrowDown}{Enter}');
        rerender(<Held listing={todays(jumpTo)} reach={{ ...reach, panelsDrawn: true }} />);

        expect(calls(reach.go)).toEqual([['today', 'push']]);
        expect(jumpTo).toHaveBeenCalledExactlyOnceWith('id-One');
      });

      it('lists the Dashboard’s Panels on G from one of its whiteboards, and goes to the Dashboard for one', async () => {
        const user = userEvent.setup();
        const reach = aReach({
          panelsDrawn: false,
          panelsUnderTheBoard: [
            { panelId: 'id-One', title: 'One', count: 1, hidden: false },
            { panelId: 'id-Two', title: 'Two', count: 2, hidden: false },
          ],
        });
        const jumpTo = vi.fn();
        const { rerender } = render(<Held listing={null} reach={reach} />);

        await user.keyboard('g');
        expect(within(shownList()!).getAllByRole('button', { name: /^(One|Two)/ }).map((one) => one.textContent)).toEqual(['One1', 'Two2']);
        await user.keyboard('{ArrowDown}{ArrowDown}{Enter}');
        rerender(<Held listing={todays(jumpTo)} reach={{ ...reach, panelsDrawn: true, panelsUnderTheBoard: undefined }} />);

        expect(calls(reach.go)).toEqual([['today', 'push']]);
        expect(jumpTo).toHaveBeenCalledExactlyOnceWith('id-Two');
      });

      it('adds an entry again on the next G', async () => {
        const user = userEvent.setup();
        const reach = wide();
        render(<Held listing={todays()} reach={reach} />);

        await user.keyboard('g{ArrowDown}{ArrowDown}{ArrowDown}{Enter}');
        await user.keyboard('g{ArrowDown}{ArrowDown}{ArrowDown}{ArrowDown}');

        expect(calls(reach.go).map(([, how]) => how)).toEqual(['push', 'push']);
      });
    });

    describe('a Panel hidden by its own Dashboard’s filter is marked, and going clears that filter only', () => {
      const hiding = () =>
        wide({
          workspaces: [
            aWorkspace('work', 'Work', [
              ['today', 'Today', [['One', 1], ['Two', 2]]],
              ['research', 'Research', [['Papers', 0, true], ['Notes', 0]]],
            ]),
            HOME(),
          ],
        });

      it('lists the other Dashboard’s hidden Panel as filtered', async () => {
        const user = userEvent.setup();
        render(<Held listing={todays()} reach={hiding()} />);

        await user.keyboard('g');

        expect(entry('Papers')).toHaveTextContent('filtered');
        expect(entry('Notes')).not.toHaveTextContent('filtered');
      });

      it('clears the filter of that Dashboard on Enter, keeps the one G was pressed on, and jumps once drawn', async () => {
        const user = userEvent.setup();
        const reach = hiding();
        const jumpTo = vi.fn();
        writeDashboardFilter(localStorage, 'today', { ...readDashboardFilter(undefined, 'today'), text: 'one' });
        writeDashboardFilter(localStorage, 'research', { ...readDashboardFilter(undefined, 'research'), text: 'zzz' });
        const { rerender } = render(<Held listing={todays()} reach={reach} />);

        await user.keyboard('g{ArrowDown}{ArrowDown}{ArrowDown}{Enter}');

        expect(readDashboardFilter(localStorage, 'research').text).toBe('');
        expect(readDashboardFilter(localStorage, 'today').text).toBe('one');
        expect(calls(reach.go)).toEqual([['research', 'push']]);
        rerender(<Held listing={researchs(jumpTo)} reach={reach} />);
        expect(jumpTo).toHaveBeenCalledExactlyOnceWith('id-Papers');
      });

      it('shows the Dashboard of a hidden Panel on a move onto it, but does not clear its filter or jump', async () => {
        const user = userEvent.setup();
        const reach = hiding();
        const jumpTo = vi.fn();
        writeDashboardFilter(localStorage, 'research', { ...readDashboardFilter(undefined, 'research'), text: 'zzz' });
        const { rerender } = render(<Held listing={todays()} reach={reach} />);

        await user.keyboard('g{ArrowDown}{ArrowDown}{ArrowDown}');
        rerender(<Held listing={researchs(jumpTo, true)} reach={reach} />);

        expect(calls(reach.go)).toEqual([['research', 'push']]);
        expect(readDashboardFilter(localStorage, 'research').text).toBe('zzz');
        expect(jumpTo).not.toHaveBeenCalled();
      });
    });

    describe('a list changed underneath keeps a valid highlight', () => {
      it('moves the highlight to the entry now in the place of one deleted, and to the new last when the last go', async () => {
        const user = userEvent.setup();
        const { rerender } = render(<Held listing={todays()} reach={wide()} />);
        await user.keyboard('g{ArrowDown}{ArrowDown}{ArrowDown}');
        expect(highlighted()).toEqual(['Papers4']);

        const withoutPapers = wide({
          workspaces: [
            aWorkspace('work', 'Work', [
              ['today', 'Today', [['One', 1], ['Two', 2]]],
              ['research', 'Research', [['Notes', 0]]],
            ]),
            HOME(),
          ],
        });
        rerender(<Held listing={todays()} reach={withoutPapers} />);
        expect(highlighted()).toEqual(['Notes0']);

        const onlyToday = wide({
          workspaces: [aWorkspace('work', 'Work', [['today', 'Today', [['One', 1], ['Two', 2]]]]), HOME()],
        });
        rerender(<Held listing={todays()} reach={onlyToday} />);
        expect(highlighted()).toEqual(['Two2']);
      });
    });

    describe('a Workspace not yet read, or that failed to load, keeps its heading', () => {
      it.each([
        { situation: 'still loading', state: 'loading' as const, line: 'Loading…' },
        { situation: 'that failed to load', state: 'failed' as const, line: 'Could not be read.' },
      ])('says so under the heading of a Workspace $situation, and lists the rest', async ({ state, line }) => {
        const user = userEvent.setup();
        const reach = wide({ workspaces: [WORK(), aWorkspace('home', 'Home', [], { state, dashboards: [] })] });
        render(<Held listing={todays()} reach={reach} />);

        await openAll(user);

        expect(headings(3)).toEqual(['Work', 'Home']);
        expect(screen.getByText(line)).toBeInTheDocument();
        expect(entry('Papers')).toBeInTheDocument();
      });
    });
  });
  /**
   * "Hide a Section the filter empties, and head Go to panel's Panels with
   * their Sections", issue 898. Which Sections the board and a snapshot hand
   * over is PanelBoard.test.tsx and panelReach.test.tsx; what the column does
   * with them is here.
   */
  describe('a Section is a sub-heading between the rows, never a target, and its title is searched like a Panel’s name', () => {
    /** The column top to bottom: `# ` before a heading, then the entries' titles. */
    const order = () =>
      [...shownList()!.querySelectorAll('h5, li button')].map((one) =>
        one.tagName === 'H5' ? `# ${one.textContent}` : (one.querySelector('span')?.textContent ?? ''),
      );
    const sectioned = (jumpTo = vi.fn()) =>
      aListing([[['Inbound', 1]], [['Triage', 2]], 'This week', [['Reply', 3], ['Call', 4]], 'Later', [['Plan', 5]]], jumpTo);

    it('draws the heading between the runs of Panels, and none above the first Panels', () => {
      render(<Held listing={sectioned()} startsHidden={false} />);

      expect(order()).toEqual(['Inbound', 'Triage', '# This week', 'Reply', 'Call', '# Later', 'Plan']);
      expect(screen.getAllByRole('list')).toHaveLength(3);
    });

    it('draws it inside its Dashboard’s group in Workspace', async () => {
      const user = userEvent.setup();
      const reach = wide({
        workspaces: [
          aWorkspace('work', 'Work', [
            ['today', 'Today', [['One', 1], 'Week', ['Two', 2]]],
            ['research', 'Research', [['Papers', 4]]],
          ]),
          HOME(),
        ],
      });
      render(<Held listing={aListing([[['One', 1]], 'Week', [['Two', 2]]])} reach={reach} />);
      await user.keyboard('g');

      expect(order()).toEqual(['One', '# Week', 'Two', 'Papers']);
      expect(screen.getByRole('heading', { name: 'Week' }).closest('section')).toBe(
        screen.getByRole('heading', { name: 'Today' }).closest('section'),
      );
    });

    it('is skipped by ↓ and ↑, and is no target', async () => {
      const user = userEvent.setup();
      const jumpTo = vi.fn();
      render(<Held listing={sectioned(jumpTo)} />);

      await user.keyboard('g');
      await user.keyboard('{ArrowDown}{ArrowDown}{ArrowDown}');
      expect(highlighted()).toEqual(['Reply3']);
      expect(jumpTo).toHaveBeenLastCalledWith('id-Reply');

      await user.keyboard('{ArrowUp}');
      expect(highlighted()).toEqual(['Triage2']);
    });

    it('goes to the first Panel under a Section on Enter where only its title matches, never to the Section', async () => {
      const user = userEvent.setup();
      const jumpTo = vi.fn();
      render(<Held listing={sectioned(jumpTo)} />);

      await user.keyboard('g');
      await user.keyboard('later');
      await user.keyboard('{Enter}');

      expect(jumpTo).toHaveBeenCalledExactlyOnceWith('id-Plan');
    });

    it('lists a Section whose Panels are all hidden by the filter', () => {
      render(<Held listing={aListing([[['Inbound', 1]], 'Filtered out', [['Gone', 0, true]]])} startsHidden={false} />);

      expect(order()).toEqual(['Inbound', '# Filtered out', 'Gone']);
    });

    it.each([
      { situation: 'a Section’s title', typed: 'this week', shown: ['# This week', 'Reply', 'Call'] },
      { situation: 'a title in any capitalisation', typed: 'LATER', shown: ['# Later', 'Plan'] },
      { situation: 'a Panel’s name under a Section', typed: 'call', shown: ['# This week', 'Call'] },
      { situation: 'a Panel’s name above every Section', typed: 'inbound', shown: ['Inbound'] },
    ])('narrows to $situation, with its Panels and heading', async ({ typed, shown }) => {
      const user = userEvent.setup();
      render(<Held listing={sectioned()} />);

      await user.keyboard('g');
      await user.keyboard(typed);

      expect(order()).toEqual(shown);
    });

    it('keeps every Panel under a Section whose title matches, in Workspace too', async () => {
      const user = userEvent.setup();
      const reach = wide({
        workspaces: [
          aWorkspace('work', 'Work', [
            ['today', 'Today', [['One', 1], 'Week', ['Two', 2], ['Three', 3], 'Later', ['Four', 4]]],
            ['research', 'Research', [['Papers', 4]]],
          ]),
          HOME(),
        ],
      });
      render(<Held listing={aListing([[['One', 1]], 'Week', [['Two', 2], ['Three', 3]], 'Later', [['Four', 4]]])} reach={reach} />);

      await user.keyboard('g');
      await user.keyboard('week');

      expect(order()).toEqual(['# Week', 'Two', 'Three']);
    });
  });

  describe('the column is resized by dragging its left edge, and a double-click puts it back', () => {
    const edge = () => screen.getByRole('separator', { name: /resize Go to panel/ });
    const drawnWidth = () => shownList()!.style.width;

    /** jsdom lays nothing out, so the column reports the width it was last drawn at. */
    function measured() {
      return vi.spyOn(HTMLElement.prototype, 'getBoundingClientRect').mockImplementation(function (this: HTMLElement) {
        return { width: parseFloat(this.style.width) || 0 } as DOMRect;
      });
    }

    function drag(from: number, to: number) {
      fireEvent.pointerDown(edge(), { pointerId: 1, button: 0, clientX: from });
      fireEvent.pointerMove(window, { pointerId: 1, clientX: to });
      fireEvent.pointerUp(window, { pointerId: 1, clientX: to });
    }

    afterEach(() => vi.restoreAllMocks());

    it('draws at 224px until dragged', () => {
      render(<Held listing={three()} startsHidden={false} />);
      expect(drawnWidth()).toBe('224px');
    });

    it.each([
      { situation: 'dragging the edge left widens it as the pointer goes', to: 700, width: '324px' },
      { situation: 'dragging it right narrows it, but never under 224px', to: 900, width: '224px' },
      { situation: 'dragging far left stops at a third of the row', to: -500, width: '400px' },
    ])('$situation', ({ to, width }) => {
      measured();
      render(<Held listing={three()} startsHidden={false} rowWidth={1200} />);
      drag(800, to);
      expect(drawnWidth()).toBe(width);
    });

    it('keeps 224px in a row so narrow that a third of it is less', () => {
      measured();
      render(<Held listing={three()} startsHidden={false} rowWidth={600} />);
      drag(800, 100);
      expect(drawnWidth()).toBe('224px');
    });

    it('follows the pointer while the drag is still held', () => {
      measured();
      render(<Held listing={three()} startsHidden={false} />);
      fireEvent.pointerDown(edge(), { pointerId: 1, button: 0, clientX: 800 });
      fireEvent.pointerMove(window, { pointerId: 1, clientX: 750 });
      expect(drawnWidth()).toBe('274px');
      fireEvent.pointerUp(window, { pointerId: 1, clientX: 750 });
    });

    it('puts the width back on Escape in the middle of a drag, remembering nothing', () => {
      measured();
      render(<Held listing={three()} startsHidden={false} />);
      fireEvent.pointerDown(edge(), { pointerId: 1, button: 0, clientX: 800 });
      fireEvent.pointerMove(window, { pointerId: 1, clientX: 700 });
      fireEvent.keyDown(window, { key: 'Escape' });
      fireEvent.pointerUp(window, { pointerId: 1, clientX: 700 });
      expect(drawnWidth()).toBe('224px');
      expect(localStorage.getItem('cockpit.panel-list-width')).toBeNull();
    });

    it('goes back to 224px on a double-click on the edge', () => {
      measured();
      render(<Held listing={three()} startsHidden={false} />);
      drag(800, 650);
      expect(drawnWidth()).toBe('374px');
      fireEvent.doubleClick(edge());
      expect(drawnWidth()).toBe('224px');
      expect(localStorage.getItem('cockpit.panel-list-width')).toBeNull();
    });

    it('is drawn at the same width after a reload, and the hidden strip has no edge and keeps its own width', async () => {
      measured();
      const first = render(<Held listing={three()} startsHidden={false} />);
      drag(800, 650);
      first.unmount();

      render(<Held listing={three()} startsHidden={false} />);
      expect(drawnWidth()).toBe('374px');

      await userEvent.click(screen.getByRole('button', { name: 'Hide Go to panel' }));
      expect(screen.queryByRole('separator')).toBeNull();
      expect(strip()!.parentElement!.className).toContain('w-8');
      expect(strip()!.parentElement!.style.width).toBe('');
    });

    it('draws a stored width wider than the row allows at what the row allows, and keeps the stored one', () => {
      localStorage.setItem('cockpit.panel-list-width', '700');
      const narrow = render(<Held listing={three()} startsHidden={false} rowWidth={900} />);
      expect(drawnWidth()).toBe('300px');
      narrow.unmount();

      render(<Held listing={three()} startsHidden={false} rowWidth={3000} />);
      expect(drawnWidth()).toBe('700px');
    });

    it('still changes for this visit where the browser refuses the write', () => {
      measured();
      vi.spyOn(Storage.prototype, 'setItem').mockImplementation(() => {
        throw new Error('refused');
      });
      render(<Held listing={three()} startsHidden={false} />);
      drag(800, 700);
      expect(drawnWidth()).toBe('324px');
    });
  });
});

describe('Dashboards', () => {
  describe('F opens Find item over the Workspace, and F and G close or switch', () => {
    const snapshot = {
      items: [
        { id: 'rent', title: 'Pay the rent', description: null, nextAction: null, sender: null, completedAt: null, updatedAt: '2026-08-02T00:00:00.000Z' },
        { id: 'vat', title: 'VAT return', description: null, nextAction: null, sender: null, completedAt: null, updatedAt: '2026-08-01T00:00:00.000Z' },
        { id: 'stray', title: 'Stray VAT note', description: null, nextAction: null, sender: null, completedAt: null, updatedAt: '2026-08-03T00:00:00.000Z' },
        { id: 'old', title: 'Old rent receipt', description: null, nextAction: null, sender: null, completedAt: '2026-08-04T00:00:00.000Z', updatedAt: '2026-08-04T00:00:00.000Z' },
      ],
      dashboards: [
        { id: 'today', name: 'Today' },
        { id: 'research', name: 'Research' },
      ],
      panels: [
        { id: 'one', dashboardId: 'today', name: 'One', kind: 'items' },
        { id: 'papers', dashboardId: 'research', name: 'Papers', kind: 'items' },
      ],
      filings: [
        { itemId: 'rent', panelId: 'one', position: 0 },
        { itemId: 'vat', panelId: 'papers', position: 0 },
      ],
      layouts: [],
      attachments: [],
      agentRuns: [],
    } as unknown as WorkspaceSnapshot;
    const finder = (over: Partial<Reach> = {}) => wide({ snapshot, ...over });
    const findList = () => screen.queryByRole('complementary', { name: 'Find item' });
    const finderBox = () => screen.getByRole('searchbox', { name: /^Find an Item/ });
    const rows = () => within(findList()!).queryAllByRole('listitem').map((row) => row.textContent);
    const calls = (go: Reach['go']) => vi.mocked(go).mock.calls.map(([to, how]) => [to.dashboardId, how]);
    const landing = () => screen.getByTestId('landing').textContent;
    const shown = (reach: Reach) => (
      <>
        <Held listing={aListing([[['One', 1]]])} reach={reach} />
        <Probe />
      </>
    );
    const aFoundRow = (name: RegExp) => screen.getByRole('button', { name });

    afterEach(() => {
      takeGoing();
      act(() => forgetLanding());
    });

    it('opens Find with the cursor in the box and nothing listed, and Shift+F opens nothing', async () => {
      const user = userEvent.setup();
      render(<Held listing={three()} reach={aReach({ snapshot })} />);

      await user.keyboard('{Shift>}F{/Shift}');
      expect(findList()).toBeNull();

      await user.keyboard('f');
      expect(screen.getByRole('heading', { name: 'Find item' })).toBeInTheDocument();
      expect(finderBox()).toHaveFocus();
      expect(findList()).toHaveTextContent('Type to find an Item.');
      expect(rows()).toEqual([]);
    });

    it.each([
      { situation: 'several Workspaces', reach: () => finder() },
      { situation: 'one Workspace', reach: () => aReach({ snapshot }) },
    ])('has no scope row, with $situation', async ({ reach }) => {
      const user = userEvent.setup();
      render(<Held listing={three()} reach={reach()} />);

      await user.keyboard('f');

      expect(screen.queryByRole('group', { name: 'Search in' })).toBeNull();
    });

    it('closes on the key of the open mode and scope, and switches keeping the text on another of the four', async () => {
      const user = userEvent.setup();
      render(<Held listing={three()} reach={finder()} />);

      await user.keyboard('g');
      await user.keyboard('adm');
      await user.click(document.body);
      await user.keyboard('f');
      expect(screen.getByRole('heading', { name: 'Find item' })).toBeInTheDocument();
      expect(finderBox()).toHaveValue('adm');

      await user.click(document.body);
      await user.keyboard('f');
      expect(findList()).toBeNull();
    });

    it('takes F as a letter in the box', async () => {
      const user = userEvent.setup();
      render(<Held listing={three()} reach={finder()} />);
      await user.keyboard('f');
      await user.keyboard('ff');
      expect(finderBox()).toHaveValue('ff');
    });

    it('is opened from the strip’s Find item, with the cursor in the box', async () => {
      const user = userEvent.setup();
      render(<Held listing={three()} reach={finder()} />);

      const find = screen.getByRole('button', { name: 'Open Find item' });
      expect(find).toHaveTextContent('Find item');
      expect(find).toHaveAttribute('title', 'Find item (F)');
      expect(find).not.toHaveTextContent('⇧');
      expect(find).not.toHaveAttribute('data-shortcut-tip');
      await user.click(find);

      expect(finderBox()).toHaveFocus();
    });

    it('names G and F in the legend of Find item too', async () => {
      const user = userEvent.setup();
      render(<Held listing={three()} reach={finder()} />);
      await user.keyboard('f');
      expect(findList()).toHaveTextContent('G Panels · F Items');
      expect(findList()).not.toHaveTextContent('⇧');
    });

    it('lists an Item only a Filter panel here gathers under that Filter panel’s name, and asks to land on its row there', async () => {
      const user = userEvent.setup();
      const gathering = {
        ...snapshot,
        panels: [
          ...snapshot.panels!,
          { id: 'due', dashboardId: 'today', name: 'Due soon', kind: 'filter', filter: { sets: [[[{ field: 'priority', values: ['high'] }]]], groupBy: 'none' } },
        ],
        items: [...snapshot.items, { ...snapshot.items[1]!, id: 'urgent', title: 'Urgent paper', priority: 'high' }],
        filings: [...snapshot.filings!, { itemId: 'urgent', panelId: 'papers', position: 1 }],
      } as unknown as WorkspaceSnapshot;
      const reach = finder({ snapshot: gathering });
      render(shown(reach));

      await user.keyboard('F');
      await user.keyboard('urgent paper{ArrowDown}');

      expect(rows()).toEqual(['Urgent paperDue soon +1']);
      expect(landing()).toContain('"item":"urgent"');
      expect(landing()).toContain('"panelId":"due"');
      expect(calls(reach.go)).toEqual([]);
    });

    describe('the matches here come first, the other Dashboards’ under their own sub-heading', () => {
      /** `rent` here (Today, One), `vat` and `rent2` elsewhere (Research, Papers), and `stray` in the Inbox. */
      const both = () =>
        ({
          ...snapshot,
          items: [
            ...snapshot.items,
            { ...snapshot.items[0]!, id: 'rent2', title: 'Rent on another Dashboard', updatedAt: '2026-08-05T00:00:00.000Z' },
          ],
          filings: [...snapshot.filings!, { itemId: 'rent2', panelId: 'papers', position: 1 }],
        }) as unknown as WorkspaceSnapshot;
      const subheading = () => within(findList()!).queryByRole('heading', { name: 'Other Dashboards' });

      it('draws this Dashboard’s matches with their Panel, then Other Dashboards over the rest as Dashboard ▸ Panel', async () => {
        const user = userEvent.setup();
        render(<Held listing={three()} reach={finder({ snapshot: both() })} />);

        await user.keyboard('f');
        await user.keyboard('rent');

        expect(rows()).toEqual(['Pay the rentOne', 'Rent on another DashboardResearch ▸ Papers']);
        const heading = subheading()!;
        expect(rows().indexOf('Pay the rentOne')).toBeLessThan(rows().indexOf('Rent on another DashboardResearch ▸ Papers'));
        expect(findList()!.querySelector('h3')).toBe(heading);
      });

      it.each([
        { situation: 'matches only here, or the Inbox’s', typed: 'stray', expected: ['Stray VAT noteInbox'], heading: false },
        { situation: 'matches only elsewhere', typed: 'return', expected: ['VAT returnResearch ▸ Papers'], heading: true },
      ])('draws the sub-heading only over the second group, for $situation', async ({ typed, expected, heading }) => {
        const user = userEvent.setup();
        render(<Held listing={three()} reach={finder({ snapshot: both() })} />);

        await user.keyboard('f');
        await user.keyboard(typed);

        expect(rows()).toEqual(expected);
        expect(subheading() !== null).toBe(heading);
      });

      it('keeps the groups of the Dashboard it began on while the screen follows the highlight onto another', async () => {
        const user = userEvent.setup();
        const reach = finder({ snapshot: both() });
        const { rerender } = render(<Held listing={three()} reach={reach} />);

        await user.keyboard('f');
        await user.keyboard('rent{ArrowDown}{ArrowDown}');
        rerender(<Held listing={three()} reach={{ ...reach, dashboardId: 'research' }} />);

        expect(rows()).toEqual(['Pay the rentOne', 'Rent on another DashboardResearch ▸ Papers']);
        expect(subheading()).not.toBeNull();
      });

      it('draws no sub-heading in a Workspace of one Dashboard', async () => {
        const user = userEvent.setup();
        const one = {
          ...snapshot,
          dashboards: [{ id: 'today', name: 'Today' }],
          panels: [{ id: 'one', dashboardId: 'today', name: 'One', kind: 'items' }],
          filings: [{ itemId: 'rent', panelId: 'one', position: 0 }],
        } as unknown as WorkspaceSnapshot;
        render(<Held listing={three()} reach={finder({ snapshot: one })} />);

        await user.keyboard('f');
        await user.keyboard('rent');

        expect(rows()).toEqual(['Pay the rentOne']);
        expect(subheading()).toBeNull();
      });
    });

    describe('with several Workspaces, Find item names the Workspace it searches', () => {
      it('reads Find an Item in Work in the box, and No open Item in Work matches the typed text', async () => {
        const user = userEvent.setup();
        render(<Held listing={three()} reach={finder()} />);

        await user.keyboard('f');
        expect(finderBox()).toHaveAttribute('placeholder', 'Find an Item in Work');
        await user.keyboard('zebra');

        expect(findList()).toHaveTextContent('No open Item in Work matches "zebra"');
      });

      it('keeps the plain box and message with one Workspace', async () => {
        const user = userEvent.setup();
        render(<Held listing={three()} reach={aReach({ snapshot })} />);

        await user.keyboard('f');
        expect(finderBox()).toHaveAttribute('placeholder', 'Find an Item');
        await user.keyboard('zebra');

        expect(findList()).toHaveTextContent('No Item matches.');
      });
    });

    describe('the screen follows the highlight onto the Item’s row, and Enter lands focus on it', () => {
      it('asks to land on a row of this Dashboard without leaving it, and on another Dashboard after one history entry', async () => {
        const user = userEvent.setup();
        const reach = finder();
        render(shown(reach));

        await user.keyboard('f');
        await user.keyboard('pay{ArrowDown}');
        expect(rows()[0]).toContain('Pay the rent');
        expect(landing()).toContain('"item":"rent"');
        expect(landing()).toContain('"focus":false');
        expect(calls(reach.go)).toEqual([]);

        await user.clear(finderBox());
        await user.keyboard('return{ArrowDown}');
        expect(rows()[0]).toContain('VAT return');
        expect(landing()).toContain('"item":"vat"');
        expect(landing()).toContain('"dashboardId":"research"');
        expect(calls(reach.go)).toEqual([['research', 'push']]);
      });

      it('asks for the Inbox rather than leaving the Dashboard for an Item filed nowhere', async () => {
        const user = userEvent.setup();
        const reach = finder();
        render(shown(reach));

        await user.keyboard('f');
        await user.keyboard('stray{ArrowDown}');

        expect(rows()[0]).toContain('Inbox');
        expect(landing()).toContain('"kind":"inbox"');
        expect(calls(reach.go)).toEqual([]);
      });

      it('goes on Enter with focus asked for, leaving the column hidden and the form closed', async () => {
        const user = userEvent.setup();
        const reach = finder();
        render(shown(reach));

        await user.keyboard('f');
        await user.keyboard('return{Enter}');

        expect(findList()).toBeNull();
        expect(screen.queryByRole('dialog')).toBeNull();
        expect(landing()).toContain('"item":"vat"');
        expect(landing()).toContain('"focus":true');
        expect(calls(reach.go)).toEqual([['research', 'push']]);
      });

      describe('a double-click on a result goes to the Item and opens its form, and never reaches the row that slides under the pointer', () => {
        const doubleClick = async (reach: Reach, typed: string, name: RegExp) => {
          const user = userEvent.setup();
          render(shownOver(reach));
          await user.keyboard('f');
          await user.keyboard(typed);
          fireEvent.click(aFoundRow(name), { detail: 1 });
          /** Whether the first click decides the Dashboard's scroll as the column hides, and the second as the form docks. */
          const decides = [takeGoing() !== undefined];
          secondClick();
          decides.push(takeGoing() !== undefined);
          return decides;
        };

        it('asks for the form of an Item on a Panel of this Dashboard', async () => {
          const reach = finder();
          await doubleClick(reach, 'pay', /^Pay the rent/);

          expect(landing()).toContain('"item":"rent"');
          expect(landing()).toContain('"open":true');
          expect(calls(reach.go)).toEqual([]);
          expect(reached).not.toHaveBeenCalled();
        });

        it('asks for the form of an Item on another Dashboard, after one history entry, its row kept in view as the form docks', async () => {
          const reach = finder();
          expect(await doubleClick(reach, 'return', /^VAT return/)).toEqual([true, true]);

          expect(landing()).toContain('"dashboardId":"research"');
          expect(landing()).toContain('"open":true');
          expect(calls(reach.go)).toEqual([['research', 'push']]);
          expect(reached).not.toHaveBeenCalled();
        });

        it('asks for the form of an Item only in the Inbox, leaving the Dashboard holding the row you were on', async () => {
          const reach = finder();
          expect(await doubleClick(reach, 'stray', /^Stray VAT note/)).toEqual([false, false]);

          expect(landing()).toContain('"kind":"inbox"');
          expect(landing()).toContain('"open":true');
          expect(reached).not.toHaveBeenCalled();
        });

        it('lands on the row and opens nothing for a single click', async () => {
          const user = userEvent.setup();
          render(shownOver(finder()));
          await user.keyboard('f');
          await user.keyboard('pay');

          fireEvent.click(aFoundRow(/^Pay the rent/), { detail: 1 });

          expect(findList()).toBeNull();
          expect(landing()).toContain('"item":"rent"');
          expect(landing()).toContain('"focus":true');
          expect(landing()).not.toContain('"open":true');
        });

        it('asks for the form once for a triple-click, and no row under the pointer reacts', async () => {
          const user = userEvent.setup();
          render(shownOver(finder()));
          await user.keyboard('f');
          await user.keyboard('pay');
          const asked: (boolean | undefined)[] = [];
          const Watch = () => {
            const waiting = useLanding();
            if (waiting && asked.at(-1) !== waiting.open) asked.push(waiting.open);
            return null;
          };
          render(<Watch />);

          fireEvent.click(aFoundRow(/^Pay the rent/), { detail: 1 });
          secondClick(2);
          secondClick(3);

          expect(asked).toEqual([false, true]);
          expect(reached).not.toHaveBeenCalled();
        });

        it('lets a fresh click on a row through once the double-click interval has passed', async () => {
          const user = userEvent.setup();
          render(shownOver(finder()));
          await user.keyboard('f');
          await user.keyboard('pay');
          vi.useFakeTimers();
          fireEvent.click(aFoundRow(/^Pay the rent/), { detail: 1 });

          act(() => vi.advanceTimersByTime(DOUBLE_CLICK_GUARD_MS + 50));
          vi.useRealTimers();
          fireEvent.mouseDown(screen.getByTestId('under'), { detail: 1 });
          fireEvent.click(screen.getByTestId('under'), { detail: 1 });
          secondClick(2);

          expect(reached.mock.calls.map(([what]) => what)).toEqual(['mousedown', 'click', 'mousedown', 'click', 'dblclick']);
        });
        it('opens the row double-clicked straight after a single click on a result, never the result', async () => {
          const user = userEvent.setup();
          render(shownOver(finder()));
          await user.keyboard('f');
          await user.keyboard('pay');
          fireEvent.click(aFoundRow(/^Pay the rent/), { detail: 1 });

          fireEvent.mouseDown(screen.getByTestId('under'), { detail: 1 });
          fireEvent.click(screen.getByTestId('under'), { detail: 1 });
          secondClick(2);

          expect(reached.mock.calls.map(([what]) => what)).toEqual(['mousedown', 'click', 'mousedown', 'click', 'dblclick']);
          expect(landing()).not.toContain('"open":true');
        });

        it('holds back the second press near the first click from a Panel that would pick up on it, and lets one elsewhere through', async () => {
          const user = userEvent.setup();
          render(shownOver(finder()));
          await user.keyboard('f');
          await user.keyboard('pay');
          fireEvent.click(aFoundRow(/^Pay the rent/), { detail: 1, clientX: 40, clientY: 60 });

          fireEvent.pointerDown(screen.getByTestId('under'), { button: 0, clientX: 42, clientY: 61 });
          expect(reached).not.toHaveBeenCalled();
          fireEvent.pointerDown(screen.getByTestId('under'), { button: 0, clientX: 300, clientY: 60 });
          expect(reached).toHaveBeenCalledWith('pointerdown');
        });

        it('lets the next press reach the row once the pointer has moved away from the first click', async () => {
          const user = userEvent.setup();
          render(shownOver(finder()));
          await user.keyboard('f');
          await user.keyboard('pay');
          fireEvent.click(aFoundRow(/^Pay the rent/), { detail: 1, clientX: 40, clientY: 60 });

          fireEvent.pointerMove(document, { clientX: 300, clientY: 60 });
          fireEvent.pointerDown(screen.getByTestId('under'), { button: 0, clientX: 40, clientY: 60 });
          secondClick(2);

          expect(reached.mock.calls.map(([what]) => what)).toEqual(['pointerdown', 'mousedown', 'click', 'dblclick']);
          expect(landing()).not.toContain('"open":true');
        });
      });

      describe('Find searches open Items only', () => {
        it('offers no Include done, and lists the open match but not a finished one', async () => {
          const user = userEvent.setup();
          render(shown(finder()));

          await user.keyboard('f');
          await user.keyboard('rent');

          expect(screen.queryByRole('checkbox', { name: 'Include done' })).toBeNull();
          expect(rows()).toEqual(['Pay the rentOne']);
        });
      });

      it('puts the screen back on Esc after moving, asking to land on nothing', async () => {
        const user = userEvent.setup();
        const reach = finder();
        render(shown(reach));

        await user.keyboard('f');
        await user.keyboard('return{ArrowDown}');
        expect(calls(reach.go)).toEqual([['research', 'push']]);
        await user.keyboard('{Escape}');

        expect(landing()).toBe('');
        expect(vi.mocked(reach.go).mock.calls.at(-1)?.[1]).toBe('back');
        expect(findList()).toBeNull();
      });
    });
  });
});
