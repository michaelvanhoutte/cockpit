import { describe, expect, it } from 'vitest';
import { fireEvent, render, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { useState } from 'react';
import type { Item } from '@cockpit/shared';
import { BoardCard } from '../../../src/whiteboard/BoardCard';
import { DEADLINE_PILLS } from '../../../src/dueDate';

/**
 * F1: a card on a whiteboard ("Brainstorming: give every Dashboard a
 * whiteboard of its own", issue 1829). Where it sits and what moving it sends
 * are the board's own walk (`tests/e2e/whiteboard.test.ts`); what it draws is
 * here, against the fields its row draws from.
 */
const NOW = Date.parse('2026-11-20T09:00:00.000Z');

function anItem(over: Partial<Item> = {}): Item {
  return {
    id: 'item-1',
    tenantId: 'tenant',
    workspaceId: 'ws',
    workspaceDecided: true,
    source: 'internal',
    sourceId: null,
    sourceLink: null,
    sender: null,
    sourceTimestamp: null,
    capturedMessage: null,
    textsSettledAt: null,
    textsProposedAt: null,
    readings: null,
    proposedPanelId: null,
    proposedPanelReason: null,
    proposedPanelFit: null,
    claudeProposals: null,
    seriesId: null,
    waitingSince: null,
    sourceResolvedAt: null,
    title: 'Ferry scene',
    description: null,
    nextAction: null,
    completedAt: null,
    startedAt: null,
    priority: null,
    prioritySetAt: null,
    dueDateChosenAt: null,
    capturedTimeZone: null,
    dueDate: null,
    dueDateSetAt: null,
    unseen: false,
    deletedAt: null,
    createdAt: '2026-11-01T10:00:00.000Z',
    updatedAt: '2026-11-01T10:00:00.000Z',
    ...over,
  } as Item;
}

const card = () => screen.getByText('Ferry scene').closest('[data-card]') as HTMLElement;

describe('Whiteboard', () => {
  describe('a card of a picked Item is filled as a picked row is, over its own background', () => {
    it.each([
      { situation: 'picked', picked: true, fill: 'card-picked' },
      { situation: 'not picked', picked: false, fill: 'bg-field' },
    ])('draws the card of an Item $situation with $fill', ({ picked, fill }) => {
      render(<BoardCard item={anItem()} sourceNames={{}} now={NOW} picked={picked} />);

      expect(card()).toHaveClass(fill);
      expect(card().classList.contains(picked ? 'bg-field' : 'card-picked')).toBe(false);
    });
  });

  describe('a card shows what its row shows', () => {
    it('draws the flag, title, status, Next:, due pill and source line from the row’s own fields', () => {
      render(
        <BoardCard
          item={anItem({ priority: 'high', startedAt: '2026-11-19T10:00:00.000Z', nextAction: 'Ring the harbour', dueDate: '2026-11-21', source: 'gmail', sender: 'Bart' })}
          sourceNames={{ gmail: 'Gmail' }}
          now={NOW}
        />,
      );
      const drawn = within(card());
      expect(drawn.getByRole('img', { name: 'High priority' })).toBeVisible();
      expect(drawn.getByText('In progress')).toBeVisible();
      expect(card()).toHaveTextContent('Next: Ring the harbour');
      expect(drawn.getByText('Due tomorrow')).toHaveClass(...DEADLINE_PILLS.near.split(' '));
      expect(drawn.getByText('Gmail · Bart')).toBeVisible();
    });

    // "Board view: an Item's step in a process can't be recorded" (issue 1895).
    it('names the stage of an Item In progress at one, in place of In progress (issue 1895)', () => {
      render(<BoardCard item={anItem({ startedAt: '2026-11-19T10:00:00.000Z', stageId: 'stage-interview' })} statusName="Interview" sourceNames={{}} now={NOW} />);
      expect(within(card()).getByText('Interview')).toBeVisible();
      expect(within(card()).queryByText('In progress')).toBeNull();
    });

    // "Item status: a closed Item's ending shows nowhere but a hidden All items column" (issue 2135).
    it('names the ending of an Item closed as Cancelled, in place of Done', () => {
      render(<BoardCard item={anItem({ completedAt: '2026-10-10T10:00:00.000Z', endingId: 'ending-cancelled' })} statusName="Cancelled" sourceNames={{}} now={NOW} />);
      expect(within(card()).getByText('Cancelled')).toBeVisible();
      expect(within(card()).queryByText('Done')).toBeNull();
    });

    it('draws a finished Item done, with no due pill', () => {
      render(<BoardCard item={anItem({ completedAt: '2026-10-10T10:00:00.000Z', dueDate: '2026-11-21' })} sourceNames={{}} now={NOW} />);
      expect(card()).toHaveAttribute('data-done');
      expect(within(card()).getByText('Done')).toBeVisible();
      expect(within(card()).queryByText('Due tomorrow')).toBeNull();
    });

    it('offers the Item’s menu from ⋮', async () => {
      const pressed: { x: number; y: number }[] = [];
      render(<BoardCard item={anItem()} sourceNames={{}} now={NOW} onMenu={(at) => pressed.push(at)} />);
      await userEvent.click(screen.getByRole('button', { name: 'Actions for Ferry scene' }));
      expect(pressed).toHaveLength(1);
    });
  });

  describe('renaming in place draws a field where the title was, and hands the title its clicks', () => {
    it('draws the field in the title’s place while it is renamed, and the title otherwise', () => {
      const { rerender, container } = render(<BoardCard item={anItem()} sourceNames={{}} now={NOW} renaming={<input aria-label="Title" defaultValue="Ferry scene" />} />);
      const drawn = () => within(container.querySelector<HTMLElement>('[data-card]')!);
      expect(drawn().getByRole('textbox', { name: 'Title' })).toHaveValue('Ferry scene');
      expect(drawn().queryByText('Ferry scene')).toBeNull();
      rerender(<BoardCard item={anItem()} sourceNames={{}} now={NOW} />);
      expect(drawn().getByText('Ferry scene')).toBeVisible();
    });

    it('tells the board of a press and a click on the title, and of none elsewhere on the card', async () => {
      const heard: string[] = [];
      render(
        <BoardCard
          item={anItem({ nextAction: 'Ring the harbour' })}
          sourceNames={{}}
          now={NOW}
          titleProps={{ onPointerDownCapture: () => heard.push('press'), onClick: () => heard.push('click') }}
        />,
      );
      await userEvent.click(screen.getByText('Ring the harbour'));
      expect(heard).toEqual([]);
      await userEvent.click(screen.getByText('Ferry scene'));
      expect(heard).toEqual(['press', 'click']);
    });
  });

  describe('a parent’s card unfolds to its children in a grid, in their own order, without placing them', () => {
    const parent = anItem({ id: 'parent', title: 'Ferry scene', childrenCount: 3, childrenDone: 2 });
    const children = ['Harbour', 'Storm', 'Arrival'].map((title, n) => anItem({ id: `child-${n}`, title, ...(n < 2 ? { completedAt: '2026-11-19T10:00:00.000Z' } : {}) }));
    function Parent() {
      const [unfolded, setUnfolded] = useState(false);
      return <BoardCard item={parent} children={children} sourceNames={{}} now={NOW} unfolded={unfolded} onUnfold={() => setUnfolded((was) => !was)} />;
    }

    it.each([
      { situation: 'folded', unfold: false, reads: [] },
      { situation: 'unfolded', unfold: true, reads: ['Harbour', 'Storm', 'Arrival'] },
    ])('$situation', async ({ unfold, reads }) => {
      render(<Parent />);
      expect(within(card()).getByText('2 of 3 done')).toBeVisible();
      if (unfold) await userEvent.click(screen.getByRole('button', { name: 'Unfold Ferry scene' }));
      const inside = screen.queryByRole('list', { name: 'Inside Ferry scene' });
      expect(inside ? within(inside).getAllByRole('listitem').map((one) => one.querySelector('[data-card]')?.getAttribute('data-card')) : []).toEqual(reads);
    });
  });

  describe('a card draws its Item’s thumbnail at its left, from the small copy', () => {
    const A = '0190d1a0-0000-7000-8000-00000000000a';
    const OTHER = '0190d1a0-0000-7000-8000-00000000000b';
    const owns = (...ids: string[]) => () => ids;
    const picture = () => card().querySelector<HTMLImageElement>('img[data-thumbnail]');

    it.each([
      { situation: 'a thumbnail among the Item’s own files', thumbnailAttachmentId: A, own: [A], drawn: `/v1/attachments/${A}/thumbnail` },
      { situation: 'no thumbnail set', thumbnailAttachmentId: null, own: [A], drawn: null },
      { situation: 'a thumbnail from before the field existed', thumbnailAttachmentId: undefined, own: [A], drawn: null },
      { situation: 'a thumbnail whose file a Merge moved to another Item', thumbnailAttachmentId: A, own: [OTHER], drawn: null },
    ])('$situation', ({ thumbnailAttachmentId, own, drawn }) => {
      render(<BoardCard item={anItem({ thumbnailAttachmentId })} sourceNames={{}} now={NOW} attachmentIdsOf={owns(...own)} />);
      expect(picture()?.getAttribute('src') ?? null).toBe(drawn);
      // Always the card's own wording, and the card is that much wider only with a picture.
      expect(card().style.width).toBe(drawn ? '276px' : '220px');
    });

    it('draws the picture 48 px square, cropped to fill, with nothing of its own to click or drag', () => {
      render(<BoardCard item={anItem({ thumbnailAttachmentId: A })} sourceNames={{}} now={NOW} attachmentIdsOf={owns(A)} />);
      const drawn = picture()!;
      expect(drawn.style.width).toBe('48px');
      expect(drawn.style.height).toBe('48px');
      expect(drawn).toHaveClass('object-cover');
      expect(drawn).toHaveAttribute('draggable', 'false');
      expect(drawn.closest('a, button')).toBeNull();
    });

    it('leaves the card text only when the copy fails to load', () => {
      render(<BoardCard item={anItem({ thumbnailAttachmentId: A })} sourceNames={{}} now={NOW} attachmentIdsOf={owns(A)} />);
      fireEvent.error(picture()!);
      expect(picture()).toBeNull();
      expect(card().style.width).toBe('220px');
      expect(card()).toHaveTextContent('Ferry scene');
    });

    it('draws a child’s thumbnail in the grid of an unfolded parent, and none for a child without', async () => {
      const parent = anItem({ id: 'parent', title: 'Ferry scene', childrenCount: 2, childrenDone: 0 });
      const children = [anItem({ id: 'c1', title: 'Harbour', thumbnailAttachmentId: A }), anItem({ id: 'c2', title: 'Storm' })];
      render(
        <BoardCard item={parent} children={children} sourceNames={{}} now={NOW} unfolded attachmentIdsOf={(id) => (id === 'c1' ? [A] : [])} />,
      );
      const inside = within(screen.getByRole('list', { name: 'Inside Ferry scene' }));
      const [harbour, storm] = inside.getAllByRole('listitem');
      expect(harbour!.querySelector('img[data-thumbnail]')?.getAttribute('src')).toBe(`/v1/attachments/${A}/thumbnail`);
      expect(storm!.querySelector('img[data-thumbnail]')).toBeNull();
    });
  });
});

/** "Item colour: an Item can't carry a mark of your own" (issue 2152): a card wears the stripe its row does. */
describe('Whiteboard', () => {
  describe('a card shows its Item’s colour as a stripe down its left edge', () => {
    it('draws a green stripe on a green card, and no tint', () => {
      render(<BoardCard item={anItem({ colour: 'green' })} sourceNames={{}} now={NOW} />);

      // Painted in the card's own background, 3px wide and 2px in from its left edge, over the fill the card keeps.
      expect(card()).toHaveAttribute('data-item-colour', 'green');
      expect(card().style.backgroundImage).toBe('linear-gradient(var(--color-cat-green), var(--color-cat-green))');
      // Its size (3px wide, 4px short of the card top and bottom) is a `calc()`, which this DOM does not keep.
      expect(card().style.backgroundPosition).toBe('2px 4px');
      expect(card().style.backgroundRepeat).toBe('no-repeat');
      expect(card()).toHaveClass('bg-field');
      expect(card().className).not.toMatch(/cat-green|tint/);
    });

    it('is not positioned, so the dots a line is dragged from stay drawn over it', () => {
      render(<BoardCard item={anItem({ colour: 'green' })} sourceNames={{}} now={NOW} />);

      expect(card()).not.toHaveClass('relative');
      expect(card().querySelector('.absolute')).toBeNull();
    });

    it('draws none for a card with no colour', () => {
      render(<BoardCard item={anItem({ colour: null })} sourceNames={{}} now={NOW} />);

      expect(card()).not.toHaveAttribute('data-item-colour');
      expect(card().style.backgroundImage).toBe('');
    });
  });
});
